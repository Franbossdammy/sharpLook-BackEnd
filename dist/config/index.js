"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const dotenv_1 = __importDefault(require("dotenv"));
const path_1 = __importDefault(require("path"));
// Load environment variables
dotenv_1.default.config({ path: path_1.default.join(__dirname, '../../.env') });
const config = {
    env: process.env.NODE_ENV || 'development',
    isLocalDev: (process.env.NODE_ENV || 'development') === 'development' && !process.env.RENDER,
    port: parseInt(process.env.PORT || '5500', 10),
    apiVersion: process.env.API_VERSION || 'v1',
    mongodb: {
        uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/sharplook',
        testUri: process.env.MONGODB_TEST_URI || 'mongodb://localhost:27017/sharplook-test',
    },
    jwt: {
        secret: process.env.JWT_SECRET || 'your-super-secret-jwt-key',
        expiresIn: process.env.JWT_EXPIRES_IN || '7d',
        refreshSecret: process.env.JWT_REFRESH_SECRET || 'your-super-secret-refresh-jwt-key',
        refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d',
    },
    email: {
        host: process.env.RESEND_HOST || 'api.resend.com', // Not required but kept for structure
        port: parseInt(process.env.RESEND_PORT || '443', 10), // Not required
        secure: true, // Always HTTPS for Resend
        user: process.env.RESEND_API_KEY || '',
        password: process.env.RESEND_API_KEY || '', // Not used but kept for structure consistency
        from: process.env.EMAIL_FROM || 'LookReal <noreply@lookreal.beauty>',
    },
    paystack: {
        secretKey: process.env.PAYSTACK_SECRET_KEY || '',
        publicKey: process.env.PAYSTACK_PUBLIC_KEY || '',
        webhookSecret: process.env.PAYSTACK_WEBHOOK_SECRET || '',
    },
    platformFeeRate: parseInt(process.env.PLATFORM_FEE_RATE || '5', 10), // ADD THIS LINE - Default 5%
    cloudinary: {
        cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
        apiKey: process.env.CLOUDINARY_API_KEY || '',
        apiSecret: process.env.CLOUDINARY_API_SECRET || '',
    },
    redis: {
        url: process.env.REDIS_URL || 'redis://localhost:6379',
        password: process.env.REDIS_PASSWORD || undefined,
        db: parseInt(process.env.REDIS_DB || '0', 10),
    },
    firebase: {
        projectId: process.env.FIREBASE_PROJECT_ID || '',
        privateKey: process.env.FIREBASE_PRIVATE_KEY || '',
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL || '',
    },
    twilio: {
        accountSid: process.env.TWILIO_ACCOUNT_SID || '',
        authToken: process.env.TWILIO_AUTH_TOKEN || '',
        phoneNumber: process.env.TWILIO_PHONE_NUMBER || '',
    },
    urls: {
        frontend: process.env.FRONTEND_URL || 'http://localhost:3000',
        // BACKEND_URL wins if set. Otherwise use the address Render gives the service
        // automatically, and on any real server fall back to the live API address,
        // so links in emails (e.g. unsubscribe) work without extra setup.
        // On a real server, a localhost BACKEND_URL (e.g. copied from a local .env) is ignored.
        backend: (() => {
            const localDev = (process.env.NODE_ENV || 'development') === 'development' && !process.env.RENDER;
            const isLocalhost = (u) => !!u && /localhost|127\.0\.0\.1/.test(u);
            const fromEnv = process.env.BACKEND_URL;
            if (fromEnv && (localDev || !isLocalhost(fromEnv)))
                return fromEnv;
            if (process.env.RENDER_EXTERNAL_URL)
                return process.env.RENDER_EXTERNAL_URL;
            return localDev ? 'http://localhost:5000' : 'https://sharplook-backend-production.onrender.com';
        })(),
    },
    rateLimit: {
        windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10),
        maxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100', 10),
    },
    fileUpload: {
        maxFileSize: parseInt(process.env.MAX_FILE_SIZE || '5242880', 10),
        allowedTypes: (process.env.ALLOWED_FILE_TYPES || 'image/jpeg,image/png,image/jpg,image/webp').split(','),
    },
    distance: {
        baseDistanceKm: parseInt(process.env.BASE_DISTANCE_KM || '5', 10),
        baseChargeNaira: parseInt(process.env.BASE_CHARGE_NAIRA || '1000', 10),
    },
    referral: {
        bonusAmount: parseInt(process.env.REFERRAL_BONUS_AMOUNT || '500', 10),
        minBookingAmount: parseInt(process.env.REFERRAL_MIN_BOOKING_AMOUNT || '2000', 10),
    },
    admin: {
        email: process.env.SUPER_ADMIN_EMAIL || 'admin@sharplook.com',
        password: process.env.SUPER_ADMIN_PASSWORD || 'SuperAdmin@123',
    },
    session: {
        secret: process.env.SESSION_SECRET || 'your-session-secret-key',
    },
    encryption: {
        key: process.env.ENCRYPTION_KEY || 'your-32-character-encryption-key',
    },
    app: {
        name: process.env.APP_NAME || 'SharpLook',
        description: process.env.APP_DESCRIPTION || 'Service Booking Platform',
        supportEmail: process.env.SUPPORT_EMAIL || 'support@lookreal.beauty',
    },
};
// Refuse to start on a real server without proper login secrets. Falling back
// to the defaults above (which are in public code) would let anyone forge a
// login token. Local development keeps the defaults for convenience.
if (!config.isLocalDev) {
    const missing = [
        ['JWT_SECRET', process.env.JWT_SECRET],
        ['JWT_REFRESH_SECRET', process.env.JWT_REFRESH_SECRET],
    ]
        .filter(([, value]) => !value || value.trim().length < 16)
        .map(([name]) => name);
    if (missing.length) {
        throw new Error(`Refusing to start: ${missing.join(', ')} must be set (at least 16 characters) on this server.`);
    }
}
exports.default = config;
//# sourceMappingURL=index.js.map