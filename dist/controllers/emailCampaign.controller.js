"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const response_1 = __importDefault(require("../utils/response"));
const error_1 = require("../middlewares/error");
const emailCampaign_service_1 = __importDefault(require("../services/emailCampaign.service"));
const marketingEmail_1 = require("../utils/marketingEmail");
const User_1 = __importDefault(require("../models/User"));
class EmailCampaignController {
    constructor() {
        this.variables = (0, error_1.asyncHandler)(async (_req, res, _next) => {
            return response_1.default.success(res, 'Variables', emailCampaign_service_1.default.getVariables());
        });
        this.list = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.list({
                status: req.query.status,
                page: Number(req.query.page) || 1,
                limit: Number(req.query.limit) || 20,
            });
            return response_1.default.success(res, 'Campaigns', data);
        });
        this.get = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.get(req.params.id);
            return response_1.default.success(res, 'Campaign', data);
        });
        this.create = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.create(req.body, req.user.id);
            return response_1.default.success(res, 'Campaign created', data, 201);
        });
        this.update = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.update(req.params.id, req.body, req.user.id);
            return response_1.default.success(res, 'Campaign saved', data);
        });
        this.remove = (0, error_1.asyncHandler)(async (req, res, _next) => {
            await emailCampaign_service_1.default.remove(req.params.id);
            return response_1.default.success(res, 'Campaign deleted');
        });
        this.duplicate = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const onlyMissed = req.body?.onlyMissed === true || req.query.onlyMissed === 'true';
            const data = await emailCampaign_service_1.default.duplicate(req.params.id, req.user.id, { onlyMissed });
            return response_1.default.success(res, 'Campaign duplicated', data, 201);
        });
        this.preview = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.preview(req.body || {});
            return response_1.default.success(res, 'Preview', data);
        });
        this.audience = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.previewAudience(req.body?.audience || req.body || {});
            return response_1.default.success(res, 'Audience', data);
        });
        this.sendTest = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.sendTest(req.params.id, req.body?.emails || [], req.user.id);
            return response_1.default.success(res, 'Test sent', data);
        });
        this.send = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.send(req.params.id, req.user.id, req.body?.scheduledAt);
            return response_1.default.success(res, data.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign sending', data);
        });
        this.cancel = (0, error_1.asyncHandler)(async (req, res, _next) => {
            const data = await emailCampaign_service_1.default.cancel(req.params.id);
            return response_1.default.success(res, 'Campaign cancelled', data);
        });
        this.unsubscribePage = async (req, res) => {
            const token = String(req.query.t || '');
            const userId = (0, marketingEmail_1.verifyUnsubscribeToken)(token);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            if (!userId) {
                return res.status(400).send(this.page('Link not valid', 'This unsubscribe link is broken or incomplete. Please use the link from the latest email.'));
            }
            const user = await User_1.default.findById(userId).select('emailMarketingOptOut').lean();
            if (user?.emailMarketingOptOut) {
                return res.send(this.page("You're unsubscribed", "You won't get marketing emails from LookReal. You'll still get emails about your bookings, payments and account.", this.button(token, 'resubscribe', 'Subscribe again', false)));
            }
            return res.send(this.page('Unsubscribe from marketing emails?', "You'll stop getting offers and news from LookReal. Emails about your bookings, payments and account will still arrive.", this.button(token, 'unsubscribe', 'Unsubscribe', true)));
        };
        this.unsubscribeAction = async (req, res) => {
            const token = String(req.query.t || '');
            const userId = (0, marketingEmail_1.verifyUnsubscribeToken)(token);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            if (!userId) {
                return res.status(400).send(this.page('Link not valid', 'This unsubscribe link is broken or incomplete.'));
            }
            try {
                if (req.query.a === 'resubscribe') {
                    await emailCampaign_service_1.default.resubscribe(userId);
                    return res.send(this.page('Welcome back', "You're subscribed to LookReal marketing emails again.", this.button(token, 'unsubscribe', 'Unsubscribe', false)));
                }
                await emailCampaign_service_1.default.unsubscribe(userId);
                return res.send(this.page("You're unsubscribed", "You won't get marketing emails from LookReal any more. Emails about your bookings, payments and account will still arrive.", this.button(token, 'resubscribe', 'Subscribe again', false)));
            }
            catch {
                return res.status(500).send(this.page('Something went wrong', 'Please try again in a moment.'));
            }
        };
    }
    // ── Public unsubscribe page ─────────────────────────────────────────────
    // GET shows a confirm button (so link scanners in mail apps can't
    // unsubscribe people by just opening the link). POST does it — that's
    // also what Gmail/Apple Mail "one-click unsubscribe" calls.
    page(title, message, form) {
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
    button(token, action, label, primary) {
        const t = encodeURIComponent(token);
        return `<form method="POST" action="?t=${t}&a=${action}" style="margin:0;">
<button type="submit" style="padding:12px 28px;border:0;border-radius:8px;font-size:15px;cursor:pointer;${primary ? 'background:#CC0000;color:#fff;' : 'background:#eee;color:#333;'}">${label}</button></form>`;
    }
}
exports.default = new EmailCampaignController();
//# sourceMappingURL=emailCampaign.controller.js.map