/**
 * Admin email marketing — mounted at /api/v1/email-campaigns
 * Super admins and admins only.
 */
declare const router: import("express-serve-static-core").Router;
export default router;
/**
 * Public unsubscribe — mounted at /api/v1/email
 * Linked from every marketing email (signed per-user token, no login).
 */
export declare const publicEmailRouter: import("express-serve-static-core").Router;
//# sourceMappingURL=emailCampaign.routes.d.ts.map