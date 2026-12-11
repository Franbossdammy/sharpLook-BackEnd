import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import ResponseHandler from '../utils/response';
import { asyncHandler } from '../middlewares/error';
import emailCampaignService from '../services/emailCampaign.service';
import { verifyUnsubscribeToken } from '../utils/marketingEmail';
import User from '../models/User';

class EmailCampaignController {
  public variables = asyncHandler(async (_req: AuthRequest, res: Response, _next: NextFunction) => {
    return ResponseHandler.success(res, 'Variables', emailCampaignService.getVariables());
  });

  public list = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.list({
      status: req.query.status as string | undefined,
      page: Number(req.query.page) || 1,
      limit: Number(req.query.limit) || 20,
    });
    return ResponseHandler.success(res, 'Campaigns', data);
  });

  public get = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.get(req.params.id);
    return ResponseHandler.success(res, 'Campaign', data);
  });

  public create = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.create(req.body, req.user!.id);
    return ResponseHandler.success(res, 'Campaign created', data, 201);
  });

  public update = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.update(req.params.id, req.body, req.user!.id);
    return ResponseHandler.success(res, 'Campaign saved', data);
  });

  public remove = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    await emailCampaignService.remove(req.params.id);
    return ResponseHandler.success(res, 'Campaign deleted');
  });

  public duplicate = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const onlyMissed = req.body?.onlyMissed === true || req.query.onlyMissed === 'true';
    const data = await emailCampaignService.duplicate(req.params.id, req.user!.id, { onlyMissed });
    return ResponseHandler.success(res, 'Campaign duplicated', data, 201);
  });

  public preview = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.preview(req.body || {});
    return ResponseHandler.success(res, 'Preview', data);
  });

  public audience = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.previewAudience(req.body?.audience || req.body || {});
    return ResponseHandler.success(res, 'Audience', data);
  });

  public sendTest = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.sendTest(req.params.id, req.body?.emails || [], req.user!.id);
    return ResponseHandler.success(res, 'Test sent', data);
  });

  public send = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.send(req.params.id, req.user!.id, req.body?.scheduledAt);
    return ResponseHandler.success(res, data.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign sending', data);
  });

  public cancel = asyncHandler(async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const data = await emailCampaignService.cancel(req.params.id);
    return ResponseHandler.success(res, 'Campaign cancelled', data);
  });

  // ── Public unsubscribe page ─────────────────────────────────────────────
  // GET shows a confirm button (so link scanners in mail apps can't
  // unsubscribe people by just opening the link). POST does it — that's
  // also what Gmail/Apple Mail "one-click unsubscribe" calls.

  private page(title: string, message: string, form?: string) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title></head>
<body style="margin:0;background:#f4f4f4;font-family:'Segoe UI',Arial,sans-serif;">
<div style="max-width:440px;margin:60px auto;padding:0 16px;">
<div style="background:#fff;border-radius:12px;padding:32px;text-align:center;">
<h1 style="margin:0 0 8px;color:#CC0000;font-size:24px;">LookReal</h1>
<h2 style="margin:0 0 12px;font-size:18px;color:#111;">${title}</h2>
<p style="margin:0 0 20px;color:#555;font-size:15px;line-height:1.5;">${message}</p>
${form || ''}
</div></div></body></html>`;
  }

  private button(token: string, action: 'unsubscribe' | 'resubscribe', label: string, primary: boolean) {
    const t = encodeURIComponent(token);
    return `<form method="POST" action="?t=${t}&a=${action}" style="margin:0;">
<button type="submit" style="padding:12px 28px;border:0;border-radius:8px;font-size:15px;cursor:pointer;${
      primary ? 'background:#CC0000;color:#fff;' : 'background:#eee;color:#333;'
    }">${label}</button></form>`;
  }

  public unsubscribePage = async (req: Request, res: Response) => {
    const token = String(req.query.t || '');
    const userId = verifyUnsubscribeToken(token);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!userId) {
      return res.status(400).send(this.page('Link not valid', 'This unsubscribe link is broken or incomplete. Please use the link from the latest email.'));
    }
    const user = await User.findById(userId).select('emailMarketingOptOut').lean();
    if (user?.emailMarketingOptOut) {
      return res.send(
        this.page(
          "You're unsubscribed",
          "You won't get marketing emails from LookReal. You'll still get emails about your bookings, payments and account.",
          this.button(token, 'resubscribe', 'Subscribe again', false)
        )
      );
    }
    return res.send(
      this.page(
        'Unsubscribe from marketing emails?',
        "You'll stop getting offers and news from LookReal. Emails about your bookings, payments and account will still arrive.",
        this.button(token, 'unsubscribe', 'Unsubscribe', true)
      )
    );
  };

  public unsubscribeAction = async (req: Request, res: Response) => {
    const token = String(req.query.t || '');
    const userId = verifyUnsubscribeToken(token);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (!userId) {
      return res.status(400).send(this.page('Link not valid', 'This unsubscribe link is broken or incomplete.'));
    }
    try {
      if (req.query.a === 'resubscribe') {
        await emailCampaignService.resubscribe(userId);
        return res.send(
          this.page('Welcome back', "You're subscribed to LookReal marketing emails again.", this.button(token, 'unsubscribe', 'Unsubscribe', false))
        );
      }
      await emailCampaignService.unsubscribe(userId);
      return res.send(
        this.page(
          "You're unsubscribed",
          "You won't get marketing emails from LookReal any more. Emails about your bookings, payments and account will still arrive.",
          this.button(token, 'resubscribe', 'Subscribe again', false)
        )
      );
    } catch {
      return res.status(500).send(this.page('Something went wrong', 'Please try again in a moment.'));
    }
  };
}

export default new EmailCampaignController();
