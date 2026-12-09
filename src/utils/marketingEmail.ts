import crypto from 'crypto';
import config from '../config';
import { IEmailCampaignContent } from '../models/EmailCampaign';

/**
 * Rendering for admin marketing emails: personalisation variables, a small
 * safe formatting language for the body, the branded HTML layout, and signed
 * unsubscribe links.
 */

const BRAND_COLOR = '#CC0000';
const BRAND_NAME = 'LookReal';

// ── Variables ─────────────────────────────────────────────────────────────

export interface MarketingRecipient {
  _id: any;
  email: string;
  firstName?: string;
  lastName?: string;
  role?: string;
  isVendor?: boolean;
  referralCode?: string;
  location?: { city?: string; state?: string };
  vendorProfile?: { businessName?: string; location?: { city?: string; state?: string } };
}

export const MARKETING_VARIABLES: Array<{ key: string; label: string; example: string; hint?: string }> = [
  { key: 'firstName', label: 'First name', example: 'Ada' },
  { key: 'lastName', label: 'Last name', example: 'Okafor' },
  { key: 'fullName', label: 'Full name', example: 'Ada Okafor' },
  { key: 'businessName', label: 'Business / store name', example: 'Ada Glam Studio', hint: 'Vendors only. Empty for clients unless you add a fallback.' },
  { key: 'email', label: 'Email address', example: 'ada@example.com' },
  { key: 'city', label: 'City', example: 'Ikeja' },
  { key: 'state', label: 'State', example: 'Lagos' },
  { key: 'referralCode', label: 'Referral code', example: 'ADA123' },
];

const KNOWN_KEYS = new Set(MARKETING_VARIABLES.map((v) => v.key));
const VAR_RE = /\{\{\s*([a-zA-Z]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;

export const variablesFor = (u: MarketingRecipient): Record<string, string> => {
  const isVendor = u.role === 'vendor' || !!u.isVendor;
  const loc = (isVendor && u.vendorProfile?.location?.city ? u.vendorProfile.location : u.location) || {};
  const first = (u.firstName || '').trim();
  const last = (u.lastName || '').trim();
  return {
    firstName: first,
    lastName: last,
    fullName: `${first} ${last}`.trim(),
    businessName: (u.vendorProfile?.businessName || '').trim(),
    email: u.email || '',
    city: (loc.city || '').trim(),
    state: (loc.state || '').trim(),
    referralCode: u.referralCode || '',
  };
};

/** Replace {{name}} / {{name|fallback}}. Unknown names are left untouched. */
export const applyVariables = (text: string, vars: Record<string, string>): string =>
  (text || '').replace(VAR_RE, (whole, key: string, fallback?: string) => {
    if (!KNOWN_KEYS.has(key)) return whole;
    const value = vars[key];
    return value ? value : (fallback ?? '');
  });

export const findUnknownVariables = (...texts: Array<string | undefined>): string[] => {
  const unknown = new Set<string>();
  for (const t of texts) {
    for (const m of (t || '').matchAll(VAR_RE)) {
      if (!KNOWN_KEYS.has(m[1])) unknown.add(m[1]);
    }
  }
  return [...unknown];
};

// ── Body formatting ───────────────────────────────────────────────────────

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const safeUrl = (url: string | undefined): string | null => {
  const u = (url || '').trim();
  return /^(https?:\/\/|mailto:)/i.test(u) ? u : null;
};

/**
 * Supported in the body:
 *   **bold**   _italic_   [link text](https://…)   bare https://links
 *   lines starting with "- " become a bullet list
 *   a blank line starts a new paragraph
 */
const formatInline = (escaped: string): string =>
  escaped
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_m, text, url) =>
      `<a href="${url}" style="color:${BRAND_COLOR};text-decoration:underline;">${text}</a>`
    )
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, (_m, pre, url) =>
      `${pre}<a href="${url}" style="color:${BRAND_COLOR};text-decoration:underline;">${url}</a>`
    )
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?]|$)/g, '$1<em>$2</em>');

export const formatBody = (text: string): string => {
  const blocks = (text || '').replace(/\r\n/g, '\n').split(/\n\s*\n/);
  return blocks
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
        const items = lines
          .map((l) => `<li style="margin:0 0 6px;">${formatInline(escapeHtml(l.replace(/^\s*[-•]\s+/, '')))}</li>`)
          .join('');
        return `<ul style="margin:0 0 16px;padding-left:22px;color:#333;font-size:15px;line-height:1.6;">${items}</ul>`;
      }
      const html = lines.map((l) => formatInline(escapeHtml(l))).join('<br>');
      return `<p style="margin:0 0 16px;color:#333;font-size:15px;line-height:1.6;">${html}</p>`;
    })
    .join('\n');
};

// ── Unsubscribe links ─────────────────────────────────────────────────────

const sign = (userId: string) =>
  crypto.createHmac('sha256', `marketing-unsub:${config.jwt.secret}`).update(userId).digest('hex').slice(0, 32);

export const unsubscribeToken = (userId: string) => `${userId}.${sign(userId)}`;

export const verifyUnsubscribeToken = (token: string): string | null => {
  const [userId, sig] = String(token || '').split('.');
  if (!userId || !sig || !/^[a-f0-9]{24}$/i.test(userId)) return null;
  const expected = sign(userId);
  if (sig.length !== expected.length) return null;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? userId : null;
};

export const unsubscribeUrl = (userId: string) =>
  `${config.urls.backend.replace(/\/+$/, '')}/api/${config.apiVersion}/email/unsubscribe?t=${encodeURIComponent(
    unsubscribeToken(userId)
  )}`;

// ── Full email ────────────────────────────────────────────────────────────

export interface RenderInput {
  subject: string;
  preheader?: string;
  content: IEmailCampaignContent;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export const renderMarketingEmail = (
  input: RenderInput,
  recipient: MarketingRecipient,
  opts: { unsubscribeHref?: string } = {}
): RenderedEmail => {
  const vars = variablesFor(recipient);
  const subject = applyVariables(input.subject, vars).replace(/\s+/g, ' ').trim();
  const preheader = applyVariables(input.preheader || '', vars).trim();
  const heading = applyVariables(input.content.heading || '', vars).trim();
  const body = applyVariables(input.content.body || '', vars);
  const buttonText = applyVariables(input.content.buttonText || '', vars).trim();
  const buttonUrl = safeUrl(applyVariables(input.content.buttonUrl || '', vars));
  const imageUrl = safeUrl(input.content.imageUrl);
  const unsub = opts.unsubscribeHref || unsubscribeUrl(String(recipient._id));
  const year = new Date().getFullYear();

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f4;font-family:'Segoe UI',Arial,sans-serif;">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}${'&nbsp;&zwnj;'.repeat(40)}</div>` : ''}
<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background-color:#f4f4f4;padding:24px 0;">
  <tr>
    <td align="center" style="padding:0 12px;">
      <table width="600" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;">
        <tr>
          <td style="background:${BRAND_COLOR};padding:24px 32px;text-align:center;">
            <h1 style="margin:0;color:#ffffff;font-size:26px;font-weight:700;letter-spacing:1px;">${BRAND_NAME}</h1>
          </td>
        </tr>
        ${imageUrl ? `<tr><td style="padding:0;"><img src="${escapeHtml(imageUrl)}" alt="" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></td></tr>` : ''}
        <tr>
          <td style="padding:32px 32px 16px;">
            ${heading ? `<h2 style="margin:0 0 16px;color:#111;font-size:22px;line-height:1.3;">${escapeHtml(heading)}</h2>` : ''}
            ${formatBody(body)}
            ${
              buttonText && buttonUrl
                ? `<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="margin:8px 0 16px;"><tr><td align="center">
                <a href="${escapeHtml(buttonUrl)}" style="display:inline-block;padding:14px 32px;background:${BRAND_COLOR};color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:16px;">${escapeHtml(buttonText)}</a>
              </td></tr></table>`
                : ''
            }
          </td>
        </tr>
        <tr>
          <td style="background:#fafafa;padding:20px 32px;text-align:center;border-top:1px solid #eee;">
            <p style="margin:0 0 6px;color:#999;font-size:12px;">You're receiving this because you have a ${BRAND_NAME} account.</p>
            <p style="margin:0 0 6px;color:#999;font-size:12px;"><a href="${escapeHtml(unsub)}" style="color:#999;text-decoration:underline;">Unsubscribe from marketing emails</a></p>
            <p style="margin:0;color:#bbb;font-size:12px;">&copy; ${year} ${BRAND_NAME} · ${escapeHtml(config.app.supportEmail)}</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  const textParts = [
    heading,
    body.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)'),
    buttonText && buttonUrl ? `${buttonText}: ${buttonUrl}` : '',
    `—\nUnsubscribe from marketing emails: ${unsub}`,
  ].filter(Boolean);

  return { subject, html, text: textParts.join('\n\n') };
};
