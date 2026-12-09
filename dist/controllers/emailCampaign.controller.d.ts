import { Request, Response, NextFunction } from 'express';
declare class EmailCampaignController {
    variables: (req: Request, res: Response, next: NextFunction) => void;
    list: (req: Request, res: Response, next: NextFunction) => void;
    get: (req: Request, res: Response, next: NextFunction) => void;
    create: (req: Request, res: Response, next: NextFunction) => void;
    update: (req: Request, res: Response, next: NextFunction) => void;
    remove: (req: Request, res: Response, next: NextFunction) => void;
    duplicate: (req: Request, res: Response, next: NextFunction) => void;
    preview: (req: Request, res: Response, next: NextFunction) => void;
    audience: (req: Request, res: Response, next: NextFunction) => void;
    sendTest: (req: Request, res: Response, next: NextFunction) => void;
    send: (req: Request, res: Response, next: NextFunction) => void;
    cancel: (req: Request, res: Response, next: NextFunction) => void;
    private page;
    private button;
    unsubscribePage: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
    unsubscribeAction: (req: Request, res: Response) => Promise<Response<any, Record<string, any>>>;
}
declare const _default: EmailCampaignController;
export default _default;
//# sourceMappingURL=emailCampaign.controller.d.ts.map