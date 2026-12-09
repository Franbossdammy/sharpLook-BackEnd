"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmailCampaignRecipient = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const emailCampaignSchema = new mongoose_1.Schema({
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
    createdBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    sentBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
emailCampaignSchema.index({ createdAt: -1 });
emailCampaignSchema.index({ status: 1, scheduledAt: 1 });
const EmailCampaign = mongoose_1.default.model('EmailCampaign', emailCampaignSchema);
exports.default = EmailCampaign;
const recipientSchema = new mongoose_1.Schema({
    campaign: { type: mongoose_1.Schema.Types.ObjectId, ref: 'EmailCampaign', required: true },
    user: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', required: true },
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
}, { timestamps: true });
// One email per user per campaign, even if the snapshot step runs twice.
recipientSchema.index({ campaign: 1, user: 1 }, { unique: true });
recipientSchema.index({ campaign: 1, status: 1 });
exports.EmailCampaignRecipient = mongoose_1.default.model('EmailCampaignRecipient', recipientSchema);
//# sourceMappingURL=EmailCampaign.js.map