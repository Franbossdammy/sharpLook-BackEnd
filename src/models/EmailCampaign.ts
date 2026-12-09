import mongoose, { Document, Schema, Model } from 'mongoose';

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

const emailCampaignSchema = new Schema<IEmailCampaign>(
  {
    name: { type: String, required: [true, 'Campaign name is required'], trim: true, maxlength: 150 },
    subject: { type: String, default: '', trim: true, maxlength: 200 },
    preheader: { type: String, trim: true, maxlength: 200 },
    content: {
      heading: { type: String, maxlength: 300 },
      body: { type: String, default: '', maxlength: 20000 },
      imageUrl: { type: String, maxlength: 1000 },
      buttonText: { type: String, maxlength: 80 },
      buttonUrl: { type: String, maxlength: 1000 },
    },
    audience: {
      type: {
        type: String,
        enum: ['all', 'clients', 'vendors', 'specific'],
        default: 'all',
      },
      kycStatuses: [{ type: String }],
      activity: [{ type: String, enum: ['active7', 'd7to30', 'd30to90', 'over90', 'never'] }],
      cities: [{ type: String, trim: true }],
      verifiedOnly: { type: Boolean, default: true },
      emails: [{ type: String, trim: true, lowercase: true }],
    },
    status: {
      type: String,
      enum: ['draft', 'scheduled', 'sending', 'sent', 'cancelled', 'failed'],
      default: 'draft',
      index: true,
    },
    scheduledAt: Date,
    startedAt: Date,
    completedAt: Date,
    stats: {
      total: { type: Number, default: 0 },
      sent: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
    },
    lastError: String,
    lockedUntil: Date,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    sentBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

emailCampaignSchema.index({ createdAt: -1 });
emailCampaignSchema.index({ status: 1, scheduledAt: 1 });

const EmailCampaign: Model<IEmailCampaign> = mongoose.model<IEmailCampaign>(
  'EmailCampaign',
  emailCampaignSchema
);

export default EmailCampaign;

// ── Recipients ────────────────────────────────────────────────────────────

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

const recipientSchema = new Schema<IEmailCampaignRecipient>(
  {
    campaign: { type: Schema.Types.ObjectId, ref: 'EmailCampaign', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    status: {
      type: String,
      enum: ['pending', 'sent', 'failed', 'skipped'],
      default: 'pending',
    },
    error: String,
    providerId: String,
    attempts: { type: Number, default: 0 },
    sentAt: Date,
  },
  { timestamps: true }
);

// One email per user per campaign, even if the snapshot step runs twice.
recipientSchema.index({ campaign: 1, user: 1 }, { unique: true });
recipientSchema.index({ campaign: 1, status: 1 });

export const EmailCampaignRecipient: Model<IEmailCampaignRecipient> =
  mongoose.model<IEmailCampaignRecipient>('EmailCampaignRecipient', recipientSchema);
