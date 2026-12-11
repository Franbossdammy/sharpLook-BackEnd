import mongoose from 'mongoose';
import { IEmailAudience, IEmailCampaign, IEmailCampaignContent } from '../models/EmailCampaign';
export interface CampaignInput {
    name?: string;
    subject?: string;
    preheader?: string;
    content?: Partial<IEmailCampaignContent>;
    audience?: Partial<IEmailAudience>;
}
declare class EmailCampaignService {
    private resend;
    private workerRunning;
    constructor();
    getVariables(): {
        key: string;
        label: string;
        example: string;
        hint?: string;
    }[];
    private cleanAudience;
    private cleanInput;
    /** Problems that block sending (not saving a draft). */
    private validateForSend;
    private resolveAudience;
    previewAudience(audience: Partial<IEmailAudience>): Promise<{
        count: number;
        vendors: number;
        clients: number;
        unsubscribedTotal: number;
        missingEmails: string[];
        sample: {
            _id: string;
            name: string;
            email: any;
            businessName: any;
            role: string;
        }[];
    }>;
    preview(input: CampaignInput & {
        userId?: string;
    }): Promise<{
        subject: string;
        html: string;
        recipient: {
            name: string;
            email: string;
            sample: boolean;
        };
        problems: string[];
    }>;
    list(params: {
        status?: string;
        page?: number;
        limit?: number;
    }): Promise<{
        items: (mongoose.FlattenMaps<IEmailCampaign> & Required<{
            _id: mongoose.Types.ObjectId;
        }> & {
            __v: number;
        })[];
        total: number;
        page: number;
        totalPages: number;
    }>;
    get(id: string): Promise<{
        campaign: mongoose.FlattenMaps<IEmailCampaign> & Required<{
            _id: mongoose.Types.ObjectId;
        }> & {
            __v: number;
        };
        progress: Record<string, number>;
        failures: (mongoose.FlattenMaps<import("../models/EmailCampaign").IEmailCampaignRecipient> & Required<{
            _id: mongoose.FlattenMaps<unknown>;
        }> & {
            __v: number;
        })[];
        missed: number;
    }>;
    create(input: CampaignInput, adminId: string): Promise<mongoose.Document<unknown, {}, IEmailCampaign, {}, {}> & IEmailCampaign & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    update(id: string, input: CampaignInput, adminId: string): Promise<mongoose.Document<unknown, {}, IEmailCampaign, {}, {}> & IEmailCampaign & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    remove(id: string): Promise<void>;
    /**
     * Copy a campaign as a new draft. With onlyMissed, the copy goes only to people
     * the original never reached (stopped, failed or still waiting), so nobody gets it twice.
     */
    duplicate(id: string, adminId: string, opts?: {
        onlyMissed?: boolean;
    }): Promise<mongoose.Document<unknown, {}, IEmailCampaign, {}, {}> & IEmailCampaign & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    sendTest(id: string, emails: string[], adminId: string): Promise<{
        email: string;
        ok: boolean;
        error?: string;
    }[]>;
    private assertCanSendFromHere;
    /** Snapshot the audience into recipient rows. Safe to run twice. */
    private snapshotRecipients;
    send(id: string, adminId: string, scheduledAt?: string): Promise<mongoose.Document<unknown, {}, IEmailCampaign, {}, {}> & IEmailCampaign & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    cancel(id: string): Promise<mongoose.Document<unknown, {}, IEmailCampaign, {}, {}> & IEmailCampaign & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    /** Called every minute by cron, and right after "send now". */
    runQueue(): Promise<void>;
    private processCampaign;
    private finishCampaign;
    /** Returns 'stop' when this campaign should pause until the next tick. */
    private sendBatch;
    unsubscribe(userId: string): Promise<void>;
    resubscribe(userId: string): Promise<void>;
}
declare const _default: EmailCampaignService;
export default _default;
//# sourceMappingURL=emailCampaign.service.d.ts.map