import mongoose, { Document, Model } from 'mongoose';
export type EmailCampaignStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'failed';
export type EmailAudienceType = 'all' | 'clients' | 'vendors' | 'specific';
export type EmailActivityBucket = 'active7' | 'd7to30' | 'd30to90' | 'over90' | 'never';
export interface IEmailCampaignContent {
    heading?: string;
    body: string;
    imageUrl?: string;
    buttonText?: string;
    buttonUrl?: string;
}
export interface IEmailAudience {
    type: EmailAudienceType;
    /** Vendors only: KYC statuses to include (empty = any) */
    kycStatuses?: string[];
    /** Activity buckets to include (empty = any) */
    activity?: EmailActivityBucket[];
    /** City names to include, case-insensitive (empty = any) */
    cities?: string[];
    /** Only users who verified their email address */
    verifiedOnly?: boolean;
    /** type === 'specific': exact email addresses */
    emails?: string[];
}
export interface IEmailCampaign extends Document {
    _id: mongoose.Types.ObjectId;
    name: string;
    subject: string;
    preheader?: string;
    content: IEmailCampaignContent;
    audience: IEmailAudience;
    status: EmailCampaignStatus;
    scheduledAt?: Date;
    startedAt?: Date;
    completedAt?: Date;
    stats: {
        total: number;
        sent: number;
        failed: number;
    };
    lastError?: string;
    /** Lease so only one worker processes a campaign at a time */
    lockedUntil?: Date;
    createdBy?: mongoose.Types.ObjectId;
    updatedBy?: mongoose.Types.ObjectId;
    sentBy?: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}
declare const EmailCampaign: Model<IEmailCampaign>;
export default EmailCampaign;
export type EmailRecipientStatus = 'pending' | 'sent' | 'failed' | 'skipped';
export interface IEmailCampaignRecipient extends Document {
    campaign: mongoose.Types.ObjectId;
    user: mongoose.Types.ObjectId;
    email: string;
    status: EmailRecipientStatus;
    error?: string;
    providerId?: string;
    attempts: number;
    sentAt?: Date;
    createdAt: Date;
    updatedAt: Date;
}
export declare const EmailCampaignRecipient: Model<IEmailCampaignRecipient>;
//# sourceMappingURL=EmailCampaign.d.ts.map