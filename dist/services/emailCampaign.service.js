"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = __importDefault(require("crypto"));
const mongoose_1 = __importDefault(require("mongoose"));
const resend_1 = require("resend");
const config_1 = __importDefault(require("../config"));
const logger_1 = __importDefault(require("../utils/logger"));
const User_1 = __importDefault(require("../models/User"));
const EmailCampaign_1 = __importStar(require("../models/EmailCampaign"));
const activity_service_1 = __importDefault(require("./activity.service"));
const errors_1 = require("../utils/errors");
const marketingEmail_1 = require("../utils/marketingEmail");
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
const TICK_BUDGET_MS = 50000; // per worker run, then yield to the next tick
const LEASE_MS = 2 * 60000;
const MAX_ATTEMPTS = 3;
const MAX_TEST_RECIPIENTS = 5;
const USER_FIELDS = 'firstName lastName email role isVendor referralCode location.city location.state ' +
    'vendorProfile.businessName vendorProfile.location.city vendorProfile.location.state vendorProfile.kycStatus';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SAMPLE_RECIPIENT = {
    _id: new mongoose_1.default.Types.ObjectId('000000000000000000000000'),
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Okafor',
    role: 'vendor',
    referralCode: 'ADA123',
    location: { city: 'Ikeja', state: 'Lagos' },
    vendorProfile: { businessName: 'Ada Glam Studio', location: { city: 'Ikeja', state: 'Lagos' } },
};
/** Recipients the campaign never reached, ignoring people who unsubscribed or were removed */
const MISSED_FILTER = {
    $or: [
        { status: { $in: ['pending', 'failed'] } },
        { status: 'skipped', error: { $not: /unsubscribed|removed/i } },
    ],
};
class EmailCampaignService {
    constructor() {
        this.workerRunning = false;
        this.resend = new resend_1.Resend(config_1.default.email.user);
    }
    getVariables() {
        return marketingEmail_1.MARKETING_VARIABLES;
    }
    // ── Input cleaning ──────────────────────────────────────────────────────
    cleanAudience(a) {
        const type = ['all', 'clients', 'vendors', 'specific'].includes(a?.type)
            ? a.type
            : 'all';
        const list = (v) => Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : [];
        const emails = list(a?.emails).map((e) => e.toLowerCase()).slice(0, 2000);
        return {
            type,
            kycStatuses: list(a?.kycStatuses).filter((k) => ['approved', 'pending', 'rejected', 'not_submitted'].includes(k)),
            activity: list(a?.activity).filter((b) => ['active7', 'd7to30', 'd30to90', 'over90', 'never'].includes(b)),
            cities: list(a?.cities).slice(0, 50),
            verifiedOnly: a?.verifiedOnly !== false,
            emails,
        };
    }
    cleanInput(input) {
        const out = {};
        if (input.name !== undefined)
            out.name = String(input.name).trim().slice(0, 150);
        if (input.subject !== undefined)
            out.subject = String(input.subject).trim().slice(0, 200);
        if (input.preheader !== undefined)
            out.preheader = String(input.preheader).trim().slice(0, 200);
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
        if (input.audience !== undefined)
            out.audience = this.cleanAudience(input.audience);
        return out;
    }
    /** Problems that block sending (not saving a draft). */
    validateForSend(c) {
        const problems = [];
        if (!c.subject?.trim())
            problems.push('Add a subject line.');
        if (!c.content?.body?.trim() && !c.content?.heading?.trim())
            problems.push('Add some content to the email.');
        if (c.content?.buttonText && !/^(https?:\/\/|mailto:)/i.test(c.content.buttonUrl || ''))
            problems.push('The button link must start with https:// (or remove the button text).');
        if (c.content?.imageUrl && !/^https?:\/\//i.test(c.content.imageUrl))
            problems.push('The image link must start with https://.');
        const unknown = (0, marketingEmail_1.findUnknownVariables)(c.subject, c.preheader, c.content?.heading, c.content?.body, c.content?.buttonText, c.content?.buttonUrl);
        if (unknown.length)
            problems.push(`Unknown variable${unknown.length > 1 ? 's' : ''}: ${unknown.map((u) => `{{${u}}}`).join(', ')}`);
        return problems;
    }
    // ── Audience ────────────────────────────────────────────────────────────
    async resolveAudience(audienceIn) {
        const audience = this.cleanAudience(audienceIn);
        const and = [
            { isDeleted: { $ne: true } },
            { emailMarketingOptOut: { $ne: true } },
            { isSuspended: { $ne: true } },
            { status: { $ne: 'suspended' } },
            { email: { $exists: true, $ne: '' } },
        ];
        if (audience.type === 'specific') {
            if (!audience.emails?.length)
                return { audience, users: [], missingEmails: [] };
            and.push({ email: { $in: audience.emails } });
        }
        else {
            if (audience.type === 'clients')
                and.push({ role: 'client', isVendor: { $ne: true } });
            else if (audience.type === 'vendors')
                and.push({ $or: [{ role: 'vendor' }, { isVendor: true }] });
            else
                and.push({ $or: [{ role: { $in: ['client', 'vendor'] } }, { isVendor: true }] });
            if (audience.verifiedOnly)
                and.push({ isEmailVerified: true });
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
        let users = (await User_1.default.find({ $and: and }).select(USER_FIELDS).lean());
        // De-duplicate by email (rare, but one email must get one message)
        const seen = new Set();
        users = users.filter((u) => {
            const e = String(u.email).toLowerCase();
            if (!EMAIL_RE.test(e) || seen.has(e))
                return false;
            seen.add(e);
            return true;
        });
        if (audience.type !== 'specific' && audience.activity?.length) {
            const wanted = new Set(audience.activity);
            const roles = audience.type === 'clients' ? ['client'] : audience.type === 'vendors' ? ['vendor'] : ['client', 'vendor'];
            const keep = new Set();
            for (const role of roles) {
                const res = await activity_service_1.default.getActivity({ role, limit: 5000 });
                for (const row of res.list.items) {
                    if (wanted.has(row.bucket))
                        keep.add(String(row._id));
                }
            }
            users = users.filter((u) => keep.has(String(u._id)));
        }
        const missingEmails = audience.type === 'specific'
            ? (audience.emails || []).filter((e) => !seen.has(e))
            : [];
        return { audience, users, missingEmails };
    }
    async previewAudience(audience) {
        const { users, missingEmails } = await this.resolveAudience(audience);
        const vendors = users.filter((u) => u.role === 'vendor' || u.isVendor).length;
        const unsubscribed = await User_1.default.countDocuments({ emailMarketingOptOut: true, isDeleted: { $ne: true } });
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
    async preview(input) {
        const clean = this.cleanInput({ subject: '', content: {}, ...input });
        let recipient = SAMPLE_RECIPIENT;
        let usingSample = true;
        if (input.userId && mongoose_1.default.isValidObjectId(input.userId)) {
            const u = await User_1.default.findById(input.userId).select(USER_FIELDS).lean();
            if (u) {
                recipient = u;
                usingSample = false;
            }
        }
        const rendered = (0, marketingEmail_1.renderMarketingEmail)({ subject: clean.subject || '', preheader: clean.preheader, content: clean.content }, recipient, { unsubscribeHref: '#unsubscribe-preview' });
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
            }),
        };
    }
    // ── CRUD ────────────────────────────────────────────────────────────────
    async list(params) {
        const page = Math.max(1, Number(params.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
        const q = {};
        if (params.status)
            q.status = params.status;
        const [items, total] = await Promise.all([
            EmailCampaign_1.default.find(q)
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .populate('createdBy', 'firstName lastName')
                .populate('sentBy', 'firstName lastName')
                .lean(),
            EmailCampaign_1.default.countDocuments(q),
        ]);
        return { items, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
    }
    async get(id) {
        const campaign = await EmailCampaign_1.default.findById(id)
            .populate('createdBy', 'firstName lastName')
            .populate('sentBy', 'firstName lastName')
            .lean();
        if (!campaign)
            throw new errors_1.NotFoundError('Campaign not found');
        const counts = await EmailCampaign_1.EmailCampaignRecipient.aggregate([
            { $match: { campaign: new mongoose_1.default.Types.ObjectId(id) } },
            { $group: { _id: '$status', n: { $sum: 1 } } },
        ]);
        const byStatus = { pending: 0, sent: 0, failed: 0, skipped: 0 };
        counts.forEach((c) => (byStatus[c._id] = c.n));
        const failures = await EmailCampaign_1.EmailCampaignRecipient.find({ campaign: id, status: { $in: ['failed', 'skipped'] } })
            .select('email status error updatedAt')
            .sort({ updatedAt: -1 })
            .limit(200)
            .lean();
        const missed = await EmailCampaign_1.EmailCampaignRecipient.countDocuments({ campaign: id, ...MISSED_FILTER });
        return { campaign, progress: byStatus, failures, missed };
    }
    async create(input, adminId) {
        const data = this.cleanInput(input);
        if (!data.name)
            throw new errors_1.BadRequestError('Give the campaign a name');
        return EmailCampaign_1.default.create({
            content: { body: '' },
            audience: this.cleanAudience({ type: 'all' }),
            ...data,
            status: 'draft',
            createdBy: adminId,
            updatedBy: adminId,
        });
    }
    async update(id, input, adminId) {
        const data = this.cleanInput(input);
        if (data.name === '')
            throw new errors_1.BadRequestError('Give the campaign a name');
        const updated = await EmailCampaign_1.default.findOneAndUpdate({ _id: id, status: 'draft' }, { $set: { ...data, updatedBy: adminId } }, { new: true });
        if (!updated) {
            const exists = await EmailCampaign_1.default.exists({ _id: id });
            if (!exists)
                throw new errors_1.NotFoundError('Campaign not found');
            throw new errors_1.BadRequestError('Only drafts can be edited. Cancel the schedule or duplicate the campaign first.');
        }
        return updated;
    }
    async remove(id) {
        const c = await EmailCampaign_1.default.findById(id);
        if (!c)
            throw new errors_1.NotFoundError('Campaign not found');
        if (c.status === 'sending')
            throw new errors_1.BadRequestError('Stop the campaign before deleting it.');
        if (c.status === 'scheduled')
            throw new errors_1.BadRequestError('Cancel the schedule before deleting it.');
        await EmailCampaign_1.EmailCampaignRecipient.deleteMany({ campaign: c._id });
        await c.deleteOne();
    }
    /**
     * Copy a campaign as a new draft. With onlyMissed, the copy goes only to people
     * the original never reached (stopped, failed or still waiting), so nobody gets it twice.
     */
    async duplicate(id, adminId, opts = {}) {
        const c = await EmailCampaign_1.default.findById(id).lean();
        if (!c)
            throw new errors_1.NotFoundError('Campaign not found');
        let audience = c.audience;
        let name = `${c.name} (copy)`;
        if (opts.onlyMissed) {
            if (c.status === 'sending' || c.status === 'scheduled') {
                throw new errors_1.BadRequestError('This campaign is still running. Wait for it to finish or stop it first.');
            }
            const missed = await EmailCampaign_1.EmailCampaignRecipient.find({
                campaign: id,
                ...MISSED_FILTER,
            })
                .select('email')
                .lean();
            const emails = [...new Set(missed.map((r) => String(r.email).toLowerCase()).filter(Boolean))];
            if (!emails.length)
                throw new errors_1.BadRequestError('Everyone on this campaign already got it. Nobody is left to send to.');
            if (emails.length > 2000)
                throw new errors_1.BadRequestError('Too many people missed out to send this way (over 2,000).');
            audience = { type: 'specific', emails };
            name = `${c.name} (rest)`;
        }
        return EmailCampaign_1.default.create({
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
    async sendTest(id, emails, adminId) {
        const c = await EmailCampaign_1.default.findById(id);
        if (!c)
            throw new errors_1.NotFoundError('Campaign not found');
        const problems = this.validateForSend(c);
        if (problems.length)
            throw new errors_1.BadRequestError(problems.join(' '));
        const to = [...new Set((emails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
        if (!to.length)
            throw new errors_1.BadRequestError('Enter at least one email address for the test.');
        if (to.length > MAX_TEST_RECIPIENTS)
            throw new errors_1.BadRequestError(`Send a test to at most ${MAX_TEST_RECIPIENTS} addresses.`);
        const bad = to.filter((e) => !EMAIL_RE.test(e));
        if (bad.length)
            throw new errors_1.BadRequestError(`Not a valid email: ${bad.join(', ')}`);
        // Personalise with the real account when the address belongs to a user,
        // otherwise with the admin's own details.
        const admin = (await User_1.default.findById(adminId).select(USER_FIELDS).lean());
        const known = (await User_1.default.find({ email: { $in: to } }).select(USER_FIELDS).lean());
        const byEmail = new Map(known.map((u) => [String(u.email).toLowerCase(), u]));
        const results = [];
        for (const email of to) {
            const person = byEmail.get(email) || { ...(admin || SAMPLE_RECIPIENT), email };
            const r = (0, marketingEmail_1.renderMarketingEmail)(c, person, { unsubscribeHref: '#test-email-unsubscribe-disabled' });
            const res = await this.resend.emails.send({
                from: config_1.default.email.from,
                to: email,
                replyTo: config_1.default.app.supportEmail,
                subject: `[TEST] ${r.subject}`,
                html: r.html,
                text: r.text,
            });
            results.push(res.error ? { email, ok: false, error: res.error.message } : { email, ok: true });
        }
        return results;
    }
    // ── Send / schedule / cancel ────────────────────────────────────────────
    assertCanSendFromHere() {
        if (!config_1.default.isLocalDev && /localhost|127\.0\.0\.1/.test(config_1.default.urls.backend)) {
            throw new errors_1.BadRequestError('The server address points to localhost, so unsubscribe links would not work. Fix BACKEND_URL on the server first.');
        }
    }
    /** Snapshot the audience into recipient rows. Safe to run twice. */
    async snapshotRecipients(c) {
        const { users } = await this.resolveAudience(c.audience);
        if (users.length) {
            const docs = users.map((u) => ({
                campaign: c._id,
                user: u._id,
                email: String(u.email).toLowerCase(),
                status: 'pending',
            }));
            try {
                await EmailCampaign_1.EmailCampaignRecipient.insertMany(docs, { ordered: false });
            }
            catch (err) {
                if (err?.code !== 11000 && !err?.writeErrors)
                    throw err; // duplicates are fine
            }
        }
        return EmailCampaign_1.EmailCampaignRecipient.countDocuments({ campaign: c._id });
    }
    async send(id, adminId, scheduledAt) {
        this.assertCanSendFromHere();
        const c = await EmailCampaign_1.default.findById(id);
        if (!c)
            throw new errors_1.NotFoundError('Campaign not found');
        if (c.status !== 'draft')
            throw new errors_1.BadRequestError('Only drafts can be sent.');
        const problems = this.validateForSend(c);
        if (problems.length)
            throw new errors_1.BadRequestError(problems.join(' '));
        const preview = await this.previewAudience(c.audience);
        if (!preview.count)
            throw new errors_1.BadRequestError('Nobody matches this audience.');
        if (scheduledAt) {
            const when = new Date(scheduledAt);
            if (isNaN(when.getTime()))
                throw new errors_1.BadRequestError('Invalid schedule time.');
            if (when.getTime() < Date.now() + 60000)
                throw new errors_1.BadRequestError('Pick a time at least a minute from now.');
            const updated = await EmailCampaign_1.default.findOneAndUpdate({ _id: id, status: 'draft' }, { $set: { status: 'scheduled', scheduledAt: when, sentBy: adminId, lastError: undefined } }, { new: true });
            if (!updated)
                throw new errors_1.BadRequestError('Only drafts can be scheduled.');
            return updated;
        }
        // Claim draft -> sending atomically so a double click can't start it twice
        const claimed = await EmailCampaign_1.default.findOneAndUpdate({ _id: id, status: 'draft' }, { $set: { status: 'sending', startedAt: new Date(), sentBy: adminId, lastError: undefined } }, { new: true });
        if (!claimed)
            throw new errors_1.BadRequestError('Only drafts can be sent.');
        const total = await this.snapshotRecipients(claimed);
        claimed.stats = { total, sent: 0, failed: 0 };
        await EmailCampaign_1.default.updateOne({ _id: claimed._id }, { $set: { 'stats.total': total } });
        setImmediate(() => this.runQueue().catch((e) => logger_1.default.error('Email queue run failed:', e)));
        return claimed;
    }
    async cancel(id) {
        const c = await EmailCampaign_1.default.findById(id);
        if (!c)
            throw new errors_1.NotFoundError('Campaign not found');
        if (c.status === 'scheduled') {
            c.status = 'draft';
            c.scheduledAt = undefined;
            await c.save();
            return c;
        }
        if (c.status === 'sending') {
            const stopped = await EmailCampaign_1.default.findOneAndUpdate({ _id: id, status: 'sending' }, { $set: { status: 'cancelled', completedAt: new Date() } }, { new: true });
            await EmailCampaign_1.EmailCampaignRecipient.updateMany({ campaign: id, status: 'pending' }, { $set: { status: 'skipped', error: 'Campaign stopped' } });
            return stopped || c;
        }
        throw new errors_1.BadRequestError('Only scheduled or sending campaigns can be cancelled.');
    }
    // ── Worker ──────────────────────────────────────────────────────────────
    /** Called every minute by cron, and right after "send now". */
    async runQueue() {
        if (this.workerRunning)
            return;
        this.workerRunning = true;
        const started = Date.now();
        try {
            // 1. Start scheduled campaigns that are due
            const due = await EmailCampaign_1.default.find({ status: 'scheduled', scheduledAt: { $lte: new Date() } });
            for (const c of due) {
                const claimed = await EmailCampaign_1.default.findOneAndUpdate({ _id: c._id, status: 'scheduled' }, { $set: { status: 'sending', startedAt: new Date() } }, { new: true });
                if (!claimed)
                    continue;
                try {
                    const total = await this.snapshotRecipients(claimed);
                    await EmailCampaign_1.default.updateOne({ _id: claimed._id }, { $set: { 'stats.total': total } });
                    logger_1.default.info(`📧 Scheduled campaign started: ${claimed.name} (${total} recipients)`);
                }
                catch (err) {
                    await EmailCampaign_1.default.updateOne({ _id: claimed._id }, { $set: { status: 'failed', lastError: `Could not build the audience: ${err?.message}` } });
                }
            }
            // 2. Send for campaigns in progress
            const sending = await EmailCampaign_1.default.find({ status: 'sending' }).select('_id').lean();
            for (const { _id } of sending) {
                if (Date.now() - started > TICK_BUDGET_MS)
                    break;
                await this.processCampaign(String(_id), started);
            }
        }
        finally {
            this.workerRunning = false;
        }
    }
    async processCampaign(id, tickStarted) {
        const now = new Date();
        const leased = await EmailCampaign_1.default.findOneAndUpdate({ _id: id, status: 'sending', $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] }, { $set: { lockedUntil: new Date(now.getTime() + LEASE_MS) } }, { new: true });
        if (!leased)
            return;
        try {
            while (Date.now() - tickStarted < TICK_BUDGET_MS) {
                // Stop promptly if an admin cancelled mid-run
                const current = await EmailCampaign_1.default.findById(id).select('status').lean();
                if (current?.status !== 'sending')
                    return;
                const batch = await EmailCampaign_1.EmailCampaignRecipient.find({ campaign: id, status: 'pending' })
                    .sort({ _id: 1 })
                    .limit(BATCH_SIZE)
                    .lean();
                if (!batch.length) {
                    await this.finishCampaign(id);
                    return;
                }
                const outcome = await this.sendBatch(leased, batch);
                if (outcome === 'stop')
                    return;
                await EmailCampaign_1.default.updateOne({ _id: id }, { $set: { lockedUntil: new Date(Date.now() + LEASE_MS) } });
                await sleep(BATCH_PAUSE_MS);
            }
        }
        catch (err) {
            logger_1.default.error(`Email campaign ${id} processing error:`, err);
            await EmailCampaign_1.default.updateOne({ _id: id }, { $set: { lastError: err?.message || 'Unknown error' } });
        }
        finally {
            await EmailCampaign_1.default.updateOne({ _id: id }, { $unset: { lockedUntil: 1 } });
        }
    }
    async finishCampaign(id) {
        const counts = await EmailCampaign_1.EmailCampaignRecipient.aggregate([
            { $match: { campaign: new mongoose_1.default.Types.ObjectId(id) } },
            { $group: { _id: '$status', n: { $sum: 1 } } },
        ]);
        const n = (s) => counts.find((c) => c._id === s)?.n || 0;
        const sent = n('sent');
        const failed = n('failed');
        await EmailCampaign_1.default.updateOne({ _id: id, status: 'sending' }, {
            $set: {
                status: sent === 0 && failed > 0 ? 'failed' : 'sent',
                completedAt: new Date(),
                'stats.sent': sent,
                'stats.failed': failed,
            },
        });
        logger_1.default.info(`📧 Email campaign ${id} finished: ${sent} sent, ${failed} failed`);
    }
    /** Returns 'stop' when this campaign should pause until the next tick. */
    async sendBatch(campaign, batch) {
        const userIds = batch.map((r) => r.user);
        const users = (await User_1.default.find({ _id: { $in: userIds } })
            .select(USER_FIELDS + ' isDeleted emailMarketingOptOut')
            .lean());
        const userMap = new Map(users.map((u) => [String(u._id), u]));
        // People who unsubscribed or were deleted after the snapshot are skipped
        const toSkip = batch.filter((r) => {
            const u = userMap.get(String(r.user));
            return !u || u.isDeleted || u.emailMarketingOptOut;
        });
        if (toSkip.length) {
            await EmailCampaign_1.EmailCampaignRecipient.updateMany({ _id: { $in: toSkip.map((r) => r._id) } }, { $set: { status: 'skipped', error: 'Unsubscribed or account removed' } });
        }
        const sendable = batch.filter((r) => !toSkip.includes(r));
        if (!sendable.length)
            return 'ok';
        const payload = sendable.map((r) => {
            const u = userMap.get(String(r.user));
            const unsub = (0, marketingEmail_1.unsubscribeUrl)(String(r.user));
            const rendered = (0, marketingEmail_1.renderMarketingEmail)(campaign, { ...u, email: r.email }, { unsubscribeHref: unsub });
            return {
                from: config_1.default.email.from,
                to: r.email,
                replyTo: config_1.default.app.supportEmail,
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
        const idempotencyKey = `campaign-${campaign._id}-${crypto_1.default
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
                await EmailCampaign_1.default.updateOne({ _id: campaign._id }, { $set: { lastError: `Email provider limit reached (${message}). Sending resumes automatically when the limit resets.` } });
                return 'stop';
            }
            // Other errors: count an attempt; give up on these rows after MAX_ATTEMPTS
            await EmailCampaign_1.EmailCampaignRecipient.updateMany({ _id: { $in: sendable.map((r) => r._id) } }, { $inc: { attempts: 1 }, $set: { error: message } });
            await EmailCampaign_1.EmailCampaignRecipient.updateMany({ _id: { $in: sendable.map((r) => r._id) }, attempts: { $gte: MAX_ATTEMPTS } }, { $set: { status: 'failed' } });
            await EmailCampaign_1.default.updateOne({ _id: campaign._id }, { $set: { lastError: message } });
            return 'stop';
        }
        const failedIdx = new Map();
        for (const e of res.data?.errors || [])
            failedIdx.set(e.index, e.message);
        const ids = res.data?.data || [];
        const ops = [];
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
            }
            else {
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
        if (ops.length)
            await EmailCampaign_1.EmailCampaignRecipient.bulkWrite(ops, { ordered: false });
        await EmailCampaign_1.default.updateOne({ _id: campaign._id }, { $inc: { 'stats.sent': okCount, 'stats.failed': failedIdx.size }, $unset: { lastError: 1 } });
        return 'ok';
    }
    // ── Unsubscribe ─────────────────────────────────────────────────────────
    async unsubscribe(userId) {
        await User_1.default.updateOne({ _id: userId, emailMarketingOptOut: { $ne: true } }, { $set: { emailMarketingOptOut: true, emailMarketingOptOutAt: new Date() } });
    }
    async resubscribe(userId) {
        await User_1.default.updateOne({ _id: userId }, { $set: { emailMarketingOptOut: false }, $unset: { emailMarketingOptOutAt: 1 } });
    }
}
exports.default = new EmailCampaignService();
//# sourceMappingURL=emailCampaign.service.js.map