import { IEmailCampaignContent } from '../models/EmailCampaign';
export interface MarketingRecipient {
    _id: any;
    email: string;
    firstName?: string;
    lastName?: string;
    role?: string;
    isVendor?: boolean;
    referralCode?: string;
    location?: {
        city?: string;
        state?: string;
    };
    vendorProfile?: {
        businessName?: string;
        location?: {
            city?: string;
            state?: string;
        };
    };
}
export declare const MARKETING_VARIABLES: Array<{
    key: string;
    label: string;
    example: string;
    hint?: string;
}>;
export declare const variablesFor: (u: MarketingRecipient) => Record<string, string>;
/** Replace {{name}} / {{name|fallback}}. Unknown names are left untouched. */
export declare const applyVariables: (text: string, vars: Record<string, string>) => string;
export declare const findUnknownVariables: (...texts: Array<string | undefined>) => string[];
export declare const formatBody: (text: string) => string;
export declare const unsubscribeToken: (userId: string) => string;
export declare const verifyUnsubscribeToken: (token: string) => string | null;
export declare const unsubscribeUrl: (userId: string) => string;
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
export declare const renderMarketingEmail: (input: RenderInput, recipient: MarketingRecipient, opts?: {
    unsubscribeHref?: string;
}) => RenderedEmail;
//# sourceMappingURL=marketingEmail.d.ts.map