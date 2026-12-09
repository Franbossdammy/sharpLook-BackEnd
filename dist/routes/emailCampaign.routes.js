"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.publicEmailRouter = void 0;
const express_1 = require("express");
const emailCampaign_controller_1 = __importDefault(require("../controllers/emailCampaign.controller"));
const auth_1 = require("../middlewares/auth");
const types_1 = require("../types");
/**
 * Admin email marketing — mounted at /api/v1/email-campaigns
 * Super admins and admins only.
 */
const router = (0, express_1.Router)();
router.use(auth_1.authenticate, (0, auth_1.authorize)(types_1.UserRole.SUPER_ADMIN, types_1.UserRole.ADMIN));
router.get('/variables', emailCampaign_controller_1.default.variables);
router.post('/preview', emailCampaign_controller_1.default.preview);
router.post('/audience', emailCampaign_controller_1.default.audience);
router.get('/', emailCampaign_controller_1.default.list);
router.post('/', emailCampaign_controller_1.default.create);
router.get('/:id', emailCampaign_controller_1.default.get);
router.patch('/:id', emailCampaign_controller_1.default.update);
router.delete('/:id', emailCampaign_controller_1.default.remove);
router.post('/:id/duplicate', emailCampaign_controller_1.default.duplicate);
router.post('/:id/test', emailCampaign_controller_1.default.sendTest);
router.post('/:id/send', emailCampaign_controller_1.default.send);
router.post('/:id/cancel', emailCampaign_controller_1.default.cancel);
exports.default = router;
/**
 * Public unsubscribe — mounted at /api/v1/email
 * Linked from every marketing email (signed per-user token, no login).
 */
exports.publicEmailRouter = (0, express_1.Router)();
exports.publicEmailRouter.get('/unsubscribe', emailCampaign_controller_1.default.unsubscribePage);
exports.publicEmailRouter.post('/unsubscribe', emailCampaign_controller_1.default.unsubscribeAction);
//# sourceMappingURL=emailCampaign.routes.js.map