import { Router } from 'express';
import emailCampaignController from '../controllers/emailCampaign.controller';
import { authenticate, authorize } from '../middlewares/auth';
import { UserRole } from '../types';

/**
 * Admin email marketing — mounted at /api/v1/email-campaigns
 * Super admins and admins only.
 */
const router = Router();

router.use(authenticate, authorize(UserRole.SUPER_ADMIN, UserRole.ADMIN));

router.get('/variables', emailCampaignController.variables);
router.post('/preview', emailCampaignController.preview);
router.post('/audience', emailCampaignController.audience);

router.get('/', emailCampaignController.list);
router.post('/', emailCampaignController.create);
router.get('/:id', emailCampaignController.get);
router.patch('/:id', emailCampaignController.update);
router.delete('/:id', emailCampaignController.remove);
router.post('/:id/duplicate', emailCampaignController.duplicate);
router.post('/:id/test', emailCampaignController.sendTest);
router.post('/:id/send', emailCampaignController.send);
router.post('/:id/cancel', emailCampaignController.cancel);

export default router;

/**
 * Public unsubscribe — mounted at /api/v1/email
 * Linked from every marketing email (signed per-user token, no login).
 */
export const publicEmailRouter = Router();
publicEmailRouter.get('/unsubscribe', emailCampaignController.unsubscribePage);
publicEmailRouter.post('/unsubscribe', emailCampaignController.unsubscribeAction);
