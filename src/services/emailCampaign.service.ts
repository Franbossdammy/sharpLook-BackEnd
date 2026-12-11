import crypto from 'crypto';
import mongoose from 'mongoose';
import { Resend } from 'resend';
import config from '../config';
import logger from '../utils/logger';
import User from '../models/User';
import EmailCampaign, {
  EmailCampaignRecipient,
  IEmailAudience,
  IEmailCampaign,
  IEmailCampaignContent,
} from '../models/EmailCampaign';
import activityService from './activity.service';
import { BadRequestError, NotFoundError } from '../utils/errors';
import {
  MARKETING_VARIABLES,
  MarketingRecipient,
  findUnknownVariables,
  renderMarketingEmail,
  unsubscribeUrl,
} from '../utils/marketingEmail';

/**
 * Admin email marketing: campaigns, audiences, previews, test sends,
 * scheduling and a resumable sending queue.
 *
 * Sending model: when a campaign is sent, its audience is snapshotted into
 * EmailCampaignRecipient rows (one per user, unique). A once-a-minute worker
 * (plus an immediate kick on "send now") sends pending rows in batches of 100
 * through Resend. Rows only move to sent/failed after Resend answers, so a
 * restart just resumes; Resend idempotency keys stop a retried batch from
 * being delivered twice.
 */

const BATCH_SIZE = 100; // Resend batch API maximum
const BATCH_PAUSE_MS = 700; // stay under Resend's default 2 requests/second
const TICK_BUDGET_MS = 50_000; // per worker run, then yield to the next tick
const LEASE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 3;
const MAX_TEST_RECIPIENTS = 5;

const USER_FIELDS =
  'firstName lastName email role isVendor referralCode location.city location.state ' +
  'vendorProfile.businessName vendorProfile.location.city vendorProfile.location.state vendorProfile.kycStatus';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SAMPLE_RECIPIENT: MarketingRecipient = {
  _id: new mongoose.Types.ObjectId('000000000000000000000000'),
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Okafor',
  role: 'vendor',
  referralCode: 'ADA123',
  location: { city: 'Ikeja', state: 'Lagos' },
  vendorProfile: { businessName: 'Ada Glam Studio', location: { city: 'Ikeja', state: 'Lagos' } },
};

export interface CampaignInput {
  name?: string;
  subject?: string;
  preheader?: string;
  content?: Partial<IEmailCampaignContent>;
  audience?: Partial<IEmailAudience>;
}

/** Recipients the campaign never reached, ignoring people who unsubscribed or were removed */
const MISSED_FILTER = {
  $or: [
    { status: { $in: ['pending', 'failed'] } },
    { status: 'skipped', error: { $not: /unsubscribed|removed/i } },
  ],
};

class EmailCampaignService {
  private resend: Resend;
  private workerRunning = false;

  constructor() {
    this.resend = new Resend(config.email.user);
  }

  public getVariables() {
    return MARKETING_VARIABLES;
  }

  // ── Input cleaning ──────────────────────────────────────────────────────

  private cleanAudience(a: Partial<IEmailAudience> | undefined): IEmailAudience {
    const type = (['all', 'clients', 'vendors', 'specific'] as const).includes(a?.type as any)
      ? (a!.type as IEmailAudience['type'])
      : 'all';
    const list = (v: any) =>
      Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : [];
    const emails = list(a?.emails).map((e) => e.toLowerCase()).slice(0, 2000);
    return {
      type,
      kycStatuses: list(a?.kycStatuses).filter((k) =>
        ['approved', 'pending', 'rejected', 'not_submitted'].includes(k)
      ),
      activity: list(a?.activity).filter((b) =>
        ['active7', 'd7to30', 'd30to90', 'over90', 'never'].includes(b)
      ) as IEmailAudience['activity'],
      cities: list(a?.cities).slice(0, 50),
      verifiedOnly: a?.verifiedOnly !== false,
      emails,
    };
  }

  private cleanInput(input: CampaignInput) {
    const out: any = {};
    if (input.name !== undefined) out.name = String(input.name).trim().slice(0, 150);
    if (input.subject !== undefined) out.subject = String(input.subject).trim().slice(0, 200);
    if (input.preheader !== undefined) out.preheader = String(input.preheader).trim().slice(0, 200);
    if (input.content !== undefined) {
      const c = input.content || {};
      out.content = {
        heading: String(c.heading || '').slice(0, 300),
        body: String(c.body || '').slice(0, 20000),
        imageUrl: String(c.imageUrl || '').trim().slice(0, 1000),
        buttonText: String(c.buttonText || '').trim().slice(0, 80),
        buttonUrl: String(c.buttonUrl || '').trim().slice(0, 1000),
      };
    }
    if (input.audience !== undefined) out.audience = this.cleanAudience(input.audience);
    return out;
  }

  /** Problems that block sending (not saving a draft). */
  private validateForSend(c: Pick<IEmailCampaign, 'subject' | 'content' | 'preheader'>): string[] {
    const problems: string[] = [];
    if (!c.subject?.trim()) problems.push('Add a subject line.');
    if (!c.content?.body?.trim() && !c.content?.heading?.trim()) problems.push('Add some content to the email.');
    if (c.content?.buttonText && !/^(https?:\/\/|mailto:)/i.test(c.content.buttonUrl || ''))
      problems.push('The button link must start with https:// (or remove the button text).');
    if (c.content?.imageUrl && !/^https?:\/\//i.test(c.content.imageUrl))
      problems.push('The image link must start with https://.');
    const unknown = findUnknownVariables(
      c.subject,
      c.preheader,
      c.content?.heading,
      c.content?.body,
      c.content?.buttonText,
      c.content?.buttonUrl
    );
    if (unknown.length)
      problems.push(`Unknown variable${unknown.length > 1 ? 's' : ''}: ${unknown.map((u) => `{{${u}}}`).join(', ')}`);
    return problems;
  }

  // ── Audience ────────────────────────────────────────────────────────────

  private async resolveAudience(audienceIn: Partial<IEmailAudience>) {
    const audience = this.cleanAudience(audienceIn);
    const and: any[] = [
      { isDeleted: { $ne: true } },
      { emailMarketingOptOut: { $ne: true } },
      { isSuspended: { $ne: true } },
      { status: { $ne: 'suspended' } },
      { email: { $exists: true, $ne: '' } },
    ];

    if (audience.type === 'specific') {
      if (!audience.emails?.length) return { audience, users: [], missingEmails: [] as string[] };
      and.push({ email: { $in: audience.emails } });
    } else {
      if (audience.type === 'clients') and.push({ role: 'client', isVendor: { $ne: true } });
      else if (audience.type === 'vendors') and.push({ $or: [{ role: 'vendor' }, { isVendor: true }] });
      else and.push({ $or: [{ role: { $in: ['client', 'vendor'] } }, { isVendor: true }] });

      if (audience.verifiedOnly) and.push({ isEmailVerified: true });

      if (audience.type === 'vendors' && audience.kycStatuses?.length) {
        const statuses = audience.kycStatuses;
        and.push({
          $or: [
            { 'vendorProfile.kycStatus': { $in: statuses } },
            ...(statuses.includes('not_submitted')
              ? [{ 'vendorProfile.kycStatus': { $exists: false } }, { 'vendorProfile.kycStatus': null }]
              : []),
          ],
        });
      }

      if (audience.cities?.length) {
        const res = audience.cities.map((c) => new RegExp(`^\\s*${escapeRegex(c)}\\s*$`, 'i'));
        and.push({ $or: [{ 'location.city': { $in: res } }, { 'vendorProfile.location.city': { $in: res } }] });
      }
    }

    let users = (await User.find({ $and: and }).select(USER_FIELDS).lean()) as any[];

    // De-duplicate by email (rare, but one email must get one message)
    const seen = new Set<string>();
    users = users.filter((u) => {
      const e = String(u.email).toLowerCase();
      if (!EMAIL_RE.test(e) || seen.has(e)) return false;
      seen.add(e);
      return true;
    });

    if (audience.type !== 'specific' && audience.activity?.length) {
      const wanted = new Set(audience.activity);
      const roles: Array<'client' | 'vendor'> =
        audience.type === 'clients' ? ['client'] : audience.type === 'vendors' ? ['vendor'] : ['client', 'vendor'];
      const keep = new Set<string>();
      for (const role of roles) {
        const res = await activityService.getActivity({ role, limit: 5000 });
        for (const row of res.list.items as any[]) {
          if (wanted.has(row.bucket)) keep.add(String(row._id));
        }
      }
      users = users.filter((u) => keep.has(String(u._id)));
    }

    const missingEmails =
      audience.type === 'specific'
        ? (audience.emails || []).filter((e) => !seen.has(e))
        : [];

    return { audience, users, missingEmails };
  }

  public async previewAudience(audience: Partial<IEmailAudience>) {
    const { users, missingEmails } = await this.resolveAudience(audience);
    const vendors = users.filter((u) => u.role === 'vendor' || u.isVendor).length;
    const unsubscribed = await User.countDocuments({ emailMarketingOptOut: true, isDeleted: { $ne: true } });
    return {
      count: users.length,
      vendors,
      clients: users.length - vendors,
      unsubscribedTotal: unsubscribed,
      missingEmails,
      sample: users.slice(0, 25).map((u) => ({
        _id: String(u._id),
        name: `${u.firstName || ''} ${u.lastName || ''}`.trim(),
        email: u.email,
        businessName: u.vendorProfile?.businessName || null,
        role: u.role === 'vendor' || u.isVendor ? 'vendor' : 'client',
      })),
    };
  }

  // ── Preview ─────────────────────────────────────────────────────────────

  public async preview(input: CampaignInput & { userId?: string }) {
    const clean = this.cleanInput({ subject: '', content: {}, ...input });
    let recipient: MarketingRecipient = SAMPLE_RECIPIENT;
    let usingSample = true;
    if (input.userId && mongoose.isValidObjectId(input.userId)) {
      const u = await User.findById(input.userId).select(USER_FIELDS).lean();
      if (u) {
        recipient = u as any;
        usingSample = false;
      }
    }
    const rendered = renderMarketingEmail(
      { subject: clean.subject || '', preheader: clean.preheader, content: clean.content },
      recipient,
      { unsubscribeHref: '#unsubscribe-preview' }
    );
    return {
      subject: rendered.subject,
      html: rendered.html,
      recipient: {
        name: `${recipient.firstName || ''} ${recipient.lastName || ''}`.trim(),
        email: recipient.email,
        sample: usingSample,
      },
      problems: this.validateForSend({
        subject: clean.subject,
        preheader: clean.preheader,
        content: clean.content,
      } as any),
    };
  }

  // ── CRUD ────────────────────────────────────────────────────────────────

  public async list(params: { status?: string; page?: number; limit?: number }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const q: any = {};
    if (params.status) q.status = params.status;
    const [items, total] = await Promise.all([
      EmailCampaign.find(q)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('createdBy', 'firstName lastName')
        .populate('sentBy', 'firstName lastName')
        .lean(),
      EmailCampaign.countDocuments(q),
    ]);
    return { items, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }

  public async get(id: string) {
    const campaign = await EmailCampaign.findById(id)
      .populate('createdBy', 'firstName lastName')
      .populate('sentBy', 'firstName lastName')
      .lean();
    if (!campaign) throw new NotFoundError('Campaign not found');

    const counts = await EmailCampaignRecipient.aggregate([
      { $match: { campaign: new mongoose.Types.ObjectId(id) } },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]);
    const byStatus: Record<string, number> = { pending: 0, sent: 0, failed: 0, skipped: 0 };
    counts.forEach((c) => (byStatus[c._id] = c.n));

    const failures = await EmailCampaignRecipient.find({ campaign: id, status: { $in: ['failed', 'skipped'] } })
      .select('email status error updatedAt')
      .sort({ updatedAt: -1 })
      .limit(200)
      .lean();

    const missed = await EmailCampaignRecipient.countDocuments({ campaign: id, ...MISSED_FILTER });

    return { campaign, progress: byStatus, failures, missed };
  }

  public async create(input: CampaignInput, adminId: string) {
    const data = this.cleanInput(input);
    if (!data.name) throw new BadRequestError('Give the campaign a name');
    return EmailCampaign.create({
      content: { body: '' },
      audience: this.cleanAudience({ type: 'all' }),
      ...data,
      status: 'draft',
      createdBy: adminId,
      updatedBy: adminId,
    });
  }

  public async update(id: string, input: CampaignInput, adminId: string) {
    const data = this.cleanInput(input);
    if (data.name === '') throw new BadRequestError('Give the campaign a name');
    const updated = await EmailCampaign.findOneAndUpdate(
      { _id: id, status: 'draft' },
      { $set: { ...data, updatedBy: adminId } },
      { new: true }
    );
    if (!updated) {
      const exists = await EmailCampaign.exists({ _id: id });
      if (!exists) throw new NotFoundError('Campaign not found');
      throw new BadRequestError('Only drafts can be edited. Cancel the schedule or duplicate the campaign first.');
    }
    return updated;
  }

  public async remove(id: string) {
    const c = await EmailCampaign.findById(id);
    if (!c) throw new NotFoundError('Campaign not found');
    if (c.status === 'sending') throw new BadRequestError('Stop the campaign before deleting it.');
    if (c.status === 'scheduled') throw new BadRequestError('Cancel the schedule before deleting it.');
    await EmailCampaignRecipient.deleteMany({ campaign: c._id });
    await c.deleteOne();
  }

  /**
   * Copy a campaign as a new draft. With onlyMissed, the copy goes only to people
   * the original never reached (stopped, failed or still waiting), so nobody gets it twice.
   */
  public async duplicate(id: string, adminId: string, opts: { onlyMissed?: boolean } = {}) {
    const c = await EmailCampaign.findById(id).lean();
    if (!c) throw new NotFoundError('Campaign not found');

    let audience: any = c.audience;
    let name = `${c.name} (copy)`;
    if (opts.onlyMissed) {
      if (c.status === 'sending' || c.status === 'scheduled') {
        throw new BadRequestError('This campaign is still running. Wait for it to finish or stop it first.');
      }
      const missed = await EmailCampaignRecipient.find({
        campaign: id,
        ...MISSED_FILTER,
      })
        .select('email')
        .lean();
      const emails = [...new Set(missed.map((r: any) => String(r.email).toLowerCase()).filter(Boolean))];
      if (!emails.length) throw new BadRequestError('Everyone on this campaign already got it. Nobody is left to send to.');
      if (emails.length > 2000) throw new BadRequestError('Too many people missed out to send this way (over 2,000).');
      audience = { type: 'specific', emails };
      name = `${c.name} (rest)`;
    }

    return EmailCampaign.create({
      name: name.slice(0, 150),
      subject: c.subject,
      preheader: c.preheader,
      content: c.content,
      audience,
      status: 'draft',
      createdBy: adminId,
      updatedBy: adminId,
    });
  }

  // ── Test send ───────────────────────────────────────────────────────────

  public async sendTest(id: string, emails: string[], adminId: string) {
    const c = await EmailCampaign.findById(id);
    if (!c) throw new NotFoundError('Campaign not found');
    const problems = this.validateForSend(c);
    if (problems.length) throw new BadRequestError(problems.join(' '));

    const to = [...new Set((emails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
    if (!to.length) throw new BadRequestError('Enter at least one email address for the test.');
    if (to.length > MAX_TEST_RECIPIENTS) throw new BadRequestError(`Send a test to at most ${MAX_TEST_RECIPIENTS} addresses.`);
    const bad = to.filter((e) => !EMAIL_RE.test(e));
    if (bad.length) throw new BadRequestError(`Not a valid email: ${bad.join(', ')}`);

    // Personalise with the real account when the address belongs to a user,
    // otherwise with the admin's own details.
    const admin = (await User.findById(adminId).select(USER_FIELDS).lean()) as any;
    const known = (await User.find({ email: { $in: to } }).select(USER_FIELDS).lean()) as any[];
    const byEmail = new Map(known.map((u) => [String(u.email).toLowerCase(), u]));

    const results: Array<{ email: string; ok: boolean; error?: string }> = [];
    for (const email of to) {
      const person = byEmail.get(email) || { ...(admin || SAMPLE_RECIPIENT), email };
      const r = renderMarketingEmail(c, person, { unsubscribeHref: '#test-email-unsubscribe-disabled' });
      const res = await this.resend.emails.send({
        from: config.email.from,
        to: email,
        replyTo: config.app.supportEmail,
        subject: `[TEST] ${r.subject}`,
        html: r.html,
        text: r.text,
      });
      results.push(res.error ? { email, ok: false, error: res.error.message } : { email, ok: true });
    }
    return results;
  }

  // ── Send / schedule / cancel ────────────────────────────────────────────

  private assertCanSendFromHere() {
    if (!config.isLocalDev && /localhost|127\.0\.0\.1/.test(config.urls.backend)) {
      throw new BadRequestError(
        'The server address points to localhost, so unsubscribe links would not work. Fix BACKEND_URL on the server first.'
      );
    }
  }

  /** Snapshot the audience into recipient rows. Safe to run twice. */
  private async snapshotRecipients(c: IEmailCampaign): Promise<number> {
    const { users } = await this.resolveAudience(c.audience);
    if (users.length) {
      const docs = users.map((u) => ({
        campaign: c._id,
        user: u._id,
        email: String(u.email).toLowerCase(),
        status: 'pending',
      }));
      try {
        await EmailCampaignRecipient.insertMany(docs, { ordered: false });
      } catch (err: any) {
        if (err?.code !== 11000 && !err?.writeErrors) throw err; // duplicates are fine
      }
    }
    return EmailCampaignRecipient.countDocuments({ campaign: c._id });
  }

  public async send(id: string, adminId: string, scheduledAt?: string) {
    this.assertCanSendFromHere();
    const c = await EmailCampaign.findById(id);
    if (!c) throw new NotFoundError('Campaign not found');
    if (c.status !== 'draft') throw new BadRequestError('Only drafts can be sent.');
    const problems = this.validateForSend(c);
    if (problems.length) throw new BadRequestError(problems.join(' '));

    const preview = await this.previewAudience(c.audience);
    if (!preview.count) throw new BadRequestError('Nobody matches this audience.');

    if (scheduledAt) {
      const when = new Date(scheduledAt);
      if (isNaN(when.getTime())) throw new BadRequestError('Invalid schedule time.');
      if (when.getTime() < Date.now() + 60_000) throw new BadRequestError('Pick a time at least a minute from now.');
      const updated = await EmailCampaign.findOneAndUpdate(
        { _id: id, status: 'draft' },
        { $set: { status: 'scheduled', scheduledAt: when, sentBy: adminId, lastError: undefined } },
        { new: true }
      );
      if (!updated) throw new BadRequestError('Only drafts can be scheduled.');
      return updated;
    }

    // Claim draft -> sending atomically so a double click can't start it twice
    const claimed = await EmailCampaign.findOneAndUpdate(
      { _id: id, status: 'draft' },
      { $set: { status: 'sending', startedAt: new Date(), sentBy: adminId, lastError: undefined } },
      { new: true }
    );
    if (!claimed) throw new BadRequestError('Only drafts can be sent.');

    const total = await this.snapshotRecipients(claimed);
    claimed.stats = { total, sent: 0, failed: 0 };
    await EmailCampaign.updateOne({ _id: claimed._id }, { $set: { 'stats.total': total } });

    setImmediate(() => this.runQueue().catch((e) => logger.error('Email queue run failed:', e)));
    return claimed;
  }

  public async cancel(id: string) {
    const c = await EmailCampaign.findById(id);
    if (!c) throw new NotFoundError('Campaign not found');
    if (c.status === 'scheduled') {
      c.status = 'draft';
      c.scheduledAt = undefined;
      await c.save();
      return c;
    }
    if (c.status === 'sending') {
      const stopped = await EmailCampaign.findOneAndUpdate(
        { _id: id, status: 'sending' },
        { $set: { status: 'cancelled', completedAt: new Date() } },
        { new: true }
      );
      await EmailCampaignRecipient.updateMany(
        { campaign: id, status: 'pending' },
        { $set: { status: 'skipped', error: 'Campaign stopped' } }
      );
      return stopped || c;
    }
    throw new BadRequestError('Only scheduled or sending campaigns can be cancelled.');
  }

  // ── Worker ──────────────────────────────────────────────────────────────

  /** Called every minute by cron, and right after "send now". */
  public async runQueue() {
    if (this.workerRunning) return;
    this.workerRunning = true;
    const started = Date.now();
    try {
      // 1. Start scheduled campaigns that are due
      const due = await EmailCampaign.find({ status: 'scheduled', scheduledAt: { $lte: new Date() } });
      for (const c of due) {
        const claimed = await EmailCampaign.findOneAndUpdate(
          { _id: c._id, status: 'scheduled' },
          { $set: { status: 'sending', startedAt: new Date() } },
          { new: true }
        );
        if (!claimed) continue;
        try {
          const total = await this.snapshotRecipients(claimed);
          await EmailCampaign.updateOne({ _id: claimed._id }, { $set: { 'stats.total': total } });
          logger.info(`📧 Scheduled campaign started: ${claimed.name} (${total} recipients)`);
        } catch (err: any) {
          await EmailCampaign.updateOne(
            { _id: claimed._id },
            { $set: { status: 'failed', lastError: `Could not build the audience: ${err?.message}` } }
          );
        }
      }

      // 2. Send for campaigns in progress
      const sending = await EmailCampaign.find({ status: 'sending' }).select('_id').lean();
      for (const { _id } of sending) {
        if (Date.now() - started > TICK_BUDGET_MS) break;
        await this.processCampaign(String(_id), started);
      }
    } finally {
      this.workerRunning = false;
    }
  }

  private async processCampaign(id: string, tickStarted: number) {
    const now = new Date();
    const leased = await EmailCampaign.findOneAndUpdate(
      { _id: id, status: 'sending', $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
      { $set: { lockedUntil: new Date(now.getTime() + LEASE_MS) } },
      { new: true }
    );
    if (!leased) return;

    try {
      while (Date.now() - tickStarted < TICK_BUDGET_MS) {
        // Stop promptly if an admin cancelled mid-run
        const current = await EmailCampaign.findById(id).select('status').lean();
        if (current?.status !== 'sending') return;

        const batch = await EmailCampaignRecipient.find({ campaign: id, status: 'pending' })
          .sort({ _id: 1 })
          .limit(BATCH_SIZE)
          .lean();
        if (!batch.length) {
          await this.finishCampaign(id);
          return;
        }

        const outcome = await this.sendBatch(leased, batch);
        if (outcome === 'stop') return;

        await EmailCampaign.updateOne(
          { _id: id },
          { $set: { lockedUntil: new Date(Date.now() + LEASE_MS) } }
        );
        await sleep(BATCH_PAUSE_MS);
      }
    } catch (err: any) {
      logger.error(`Email campaign ${id} processing error:`, err);
      await EmailCampaign.updateOne({ _id: id }, { $set: { lastError: err?.message || 'Unknown error' } });
    } finally {
      await EmailCampaign.updateOne({ _id: id }, { $unset: { lockedUntil: 1 } });
    }
  }

  private async finishCampaign(id: string) {
    const counts = await EmailCampaignRecipient.aggregate([
      { $match: { campaign: new mongoose.Types.ObjectId(id) } },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]);
    const n = (s: string) => counts.find((c) => c._id === s)?.n || 0;
    const sent = n('sent');
    const failed = n('failed');
    await EmailCampaign.updateOne(
      { _id: id, status: 'sending' },
      {
        $set: {
          status: sent === 0 && failed > 0 ? 'failed' : 'sent',
          completedAt: new Date(),
          'stats.sent': sent,
          'stats.failed': failed,
        },
      }
    );
    logger.info(`📧 Email campaign ${id} finished: ${sent} sent, ${failed} failed`);
  }

  /** Returns 'stop' when this campaign should pause until the next tick. */
  private async sendBatch(campaign: IEmailCampaign, batch: any[]): Promise<'ok' | 'stop'> {
    const userIds = batch.map((r) => r.user);
    const users = (await User.find({ _id: { $in: userIds } })
      .select(USER_FIELDS + ' isDeleted emailMarketingOptOut')
      .lean()) as any[];
    const userMap = new Map(users.map((u) => [String(u._id), u]));

    // People who unsubscribed or were deleted after the snapshot are skipped
    const toSkip = batch.filter((r) => {
      const u = userMap.get(String(r.user));
      return !u || u.isDeleted || u.emailMarketingOptOut;
    });
    if (toSkip.length) {
      await EmailCampaignRecipient.updateMany(
        { _id: { $in: toSkip.map((r) => r._id) } },
        { $set: { status: 'skipped', error: 'Unsubscribed or account removed' } }
      );
    }
    const sendable = batch.filter((r) => !toSkip.includes(r));
    if (!sendable.length) return 'ok';

    const payload = sendable.map((r) => {
      const u = userMap.get(String(r.user));
      const unsub = unsubscribeUrl(String(r.user));
      const rendered = renderMarketingEmail(campaign, { ...u, email: r.email }, { unsubscribeHref: unsub });
      return {
        from: config.email.from,
        to: r.email,
        replyTo: config.app.supportEmail,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: {
          'List-Unsubscribe': `<${unsub}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        tags: [{ name: 'campaign', value: String(campaign._id) }],
      };
    });

    const idempotencyKey = `campaign-${campaign._id}-${crypto
      .createHash('sha256')
      .update(sendable.map((r) => String(r._id)).join(','))
      .digest('hex')
      .slice(0, 32)}`;

    const res = await this.resend.batch.send(payload, { batchValidation: 'permissive', idempotencyKey });

    if (res.error) {
      const name = String(res.error.name || '');
      const message = res.error.message || name;
      if (/rate_limit/.test(name)) {
        await sleep(2000);
        return 'stop';
      }
      if (/quota/.test(name)) {
        await EmailCampaign.updateOne(
          { _id: campaign._id },
          { $set: { lastError: `Email provider limit reached (${message}). Sending resumes automatically when the limit resets.` } }
        );
        return 'stop';
      }
      // Other errors: count an attempt; give up on these rows after MAX_ATTEMPTS
      await EmailCampaignRecipient.updateMany(
        { _id: { $in: sendable.map((r) => r._id) } },
        { $inc: { attempts: 1 }, $set: { error: message } }
      );
      await EmailCampaignRecipient.updateMany(
        { _id: { $in: sendable.map((r) => r._id) }, attempts: { $gte: MAX_ATTEMPTS } },
        { $set: { status: 'failed' } }
      );
      await EmailCampaign.updateOne({ _id: campaign._id }, { $set: { lastError: message } });
      return 'stop';
    }

    const failedIdx = new Map<number, string>();
    for (const e of (res.data as any)?.errors || []) failedIdx.set(e.index, e.message);
    const ids: Array<{ id: string }> = (res.data as any)?.data || [];

    const ops: any[] = [];
    let okCount = 0;
    let idPos = 0;
    sendable.forEach((r, i) => {
      if (failedIdx.has(i)) {
        ops.push({
          updateOne: {
            filter: { _id: r._id },
            update: { $set: { status: 'failed', error: failedIdx.get(i) }, $inc: { attempts: 1 } },
          },
        });
      } else {
        okCount++;
        ops.push({
          updateOne: {
            filter: { _id: r._id },
            update: {
              $set: { status: 'sent', sentAt: new Date(), providerId: ids[idPos++]?.id },
              $inc: { attempts: 1 },
              $unset: { error: 1 },
            },
          },
        });
      }
    });
    if (ops.length) await EmailCampaignRecipient.bulkWrite(ops, { ordered: false });
    await EmailCampaign.updateOne(
      { _id: campaign._id },
      { $inc: { 'stats.sent': okCount, 'stats.failed': failedIdx.size }, $unset: { lastError: 1 } }
    );
    return 'ok';
  }

  // ── Unsubscribe ─────────────────────────────────────────────────────────

  public async unsubscribe(userId: string) {
    await User.updateOne(
      { _id: userId, emailMarketingOptOut: { $ne: true } },
      { $set: { emailMarketingOptOut: true, emailMarketingOptOutAt: new Date() } }
    );
  }

  public async resubscribe(userId: string) {
    await User.updateOne({ _id: userId }, { $set: { emailMarketingOptOut: false }, $unset: { emailMarketingOptOutAt: 1 } });
  }
}

export default new EmailCampaignService();
