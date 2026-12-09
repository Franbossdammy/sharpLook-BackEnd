"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const helmet_1 = __importDefault(require("helmet"));
const morgan_1 = __importDefault(require("morgan"));
const compression_1 = __importDefault(require("compression"));
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const express_mongo_sanitize_1 = __importDefault(require("express-mongo-sanitize"));
const hpp_1 = __importDefault(require("hpp"));
const config_1 = __importDefault(require("./config"));
const error_1 = require("./middlewares/error");
const rateLimit_1 = require("./middlewares/rateLimit");
const response_1 = __importDefault(require("./utils/response"));
class App {
    constructor() {
        this.app = (0, express_1.default)();
        this.initializeMiddlewares();
        this.initializeRoutes();
        this.initializeErrorHandling();
    }
    initializeMiddlewares() {
        // Trust proxy (must be first on Render/Heroku)
        this.app.set('trust proxy', 1);
        // CORS must be before helmet and all other middlewares
        this.app.use((0, cors_1.default)({
            origin: true,
            credentials: true,
            methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
            optionsSuccessStatus: 200,
        }));
        // Serve WebRTC HTML for mobile app calls (before helmet so CSP doesn't block it)
        this.app.get('/webrtc', (_req, res) => {
            res.setHeader('Content-Type', 'text/html');
            res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src *; media-src *;");
            res.send(require('./webrtc-page').webrtcPageHtml);
        });
        // Security middlewares
        this.app.use((0, helmet_1.default)({
            crossOriginResourcePolicy: { policy: "cross-origin" },
            contentSecurityPolicy: false,
        }));
        // Body parser middlewares
        // Keep the exact bytes Paystack sent: its webhook signature is computed on
        // the raw body, and re-stringifying the parsed JSON doesn't always match.
        this.app.use(express_1.default.json({
            limit: '10mb',
            verify: (req, _res, buf) => {
                if (req.originalUrl?.includes('/webhooks/'))
                    req.rawBody = buf;
            },
        }));
        this.app.use(express_1.default.urlencoded({ extended: true, limit: '10mb' }));
        this.app.use((0, cookie_parser_1.default)());
        // Data sanitization against NoSQL query injection
        this.app.use((0, express_mongo_sanitize_1.default)());
        // Prevent parameter pollution
        this.app.use((0, hpp_1.default)());
        // Compression middleware
        this.app.use((0, compression_1.default)());
        // Logging middleware
        if (config_1.default.env === 'development') {
            this.app.use((0, morgan_1.default)('dev'));
        }
        else {
            this.app.use((0, morgan_1.default)('combined'));
        }
        // Rate limiting
        // Webhooks are signed server-to-server calls — never rate-limit them, or a
        // burst of Paystack retries could drop real payment confirmations.
        this.app.use(`/api/${config_1.default.apiVersion}`, (req, res, next) => req.path.startsWith('/webhooks/') ? next() : (0, rateLimit_1.apiLimiter)(req, res, next));
    }
    initializeRoutes() {
        // Health check route
        this.app.get('/health', (_req, res) => {
            response_1.default.success(res, 'Server is running', {
                status: 'healthy',
                environment: config_1.default.env,
                timestamp: new Date().toISOString(),
                uptime: process.uptime(),
            });
        });
        // API welcome route
        this.app.get(`/api/${config_1.default.apiVersion}`, (_req, res) => {
            response_1.default.success(res, 'Welcome to SharpLook API', {
                version: config_1.default.apiVersion,
                description: config_1.default.app.description,
                documentation: `${config_1.default.urls.backend}/api/${config_1.default.apiVersion}/docs`,
            });
        });
        // Import routes
        const authRoutes = require('./routes/auth.routes').default;
        const userRoutes = require('./routes/user.routes').default;
        const categoryRoutes = require('./routes/category.routes').default;
        const serviceRoutes = require('./routes/service.routes').default;
        const bookingRoutes = require('./routes/booking.routes').default;
        const paymentRoutes = require('./routes/payment.routes').default;
        const disputeRoutes = require('./routes/dispute.routes').default;
        const reviewRoutes = require('./routes/review.routes').default;
        const chatRoutes = require('./routes/chat.routes').default;
        const notificationRoutes = require('./routes/notification.routes').default;
        const referralRoutes = require('./routes/referral.routes').default;
        const analyticsRoutes = require('./routes/analytics.routes').default;
        const subscriptionRoutes = require('./routes/subscription.routes').default;
        const offerRoutes = require('./routes/offer.routes').default;
        const productRoutes = require('./routes/product.routes').default;
        const OrderRoutes = require('./routes/order.routes').default;
        const disputeProductRoutes = require('./routes/disputeProduct.routes').default;
        const vendorAnalytics = require('./routes/vendorAnalytics.routes').default;
        const vendorRoutes = require('./routes/vendor.routes').default;
        const callRoutes = require('./routes/call.routes').default;
        const transactionRoutes = require('./routes/transaction.routes').default;
        const sharpPayRoutes = require('./routes/sharpPay.routes').default;
        const webhooks = require('./routes/webhooks.routes').default;
        const redFlagsRoutes = require('./routes/redFlag.routes').default;
        const auditLogRoutes = require('./routes/auditLog.routes').default;
        const blogRoutes = require('./routes/blog.routes').default;
        const appConfigRoutes = require('./routes/appConfig.routes').default;
        const couponRoutes = require('./routes/coupon.routes').default;
        const promoRoutes = require('./routes/promo.routes').default;
        const emailCampaignRoutesModule = require('./routes/emailCampaign.routes');
        const { auditMiddleware } = require('./middlewares/auditLog');
        // ✅ Import message routes
        const messageRoutes = require('./routes/message.routes').default;
        // ✅ Import startCronJobs correctly
        const { startCronJobs } = require('./utils/cronJobs');
        // Mount routes with audit logging on key resources
        this.app.use(`/api/${config_1.default.apiVersion}/auth`, auditMiddleware('auth'), authRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/users`, auditMiddleware('user'), userRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/categories`, auditMiddleware('category'), categoryRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/services`, auditMiddleware('service'), serviceRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/bookings`, auditMiddleware('booking'), bookingRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/payments`, auditMiddleware('payment'), paymentRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/disputes`, auditMiddleware('dispute'), disputeRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/reviews`, auditMiddleware('review'), reviewRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/chat`, chatRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/notifications`, notificationRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/referrals`, auditMiddleware('referral'), referralRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/analytics`, analyticsRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/subscriptions`, auditMiddleware('subscription'), subscriptionRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/offers`, auditMiddleware('offer'), offerRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/products`, auditMiddleware('product'), productRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/orders`, auditMiddleware('order'), OrderRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/disputesProduct`, auditMiddleware('dispute-product'), disputeProductRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/vendorAnalytics`, vendorAnalytics);
        this.app.use(`/api/${config_1.default.apiVersion}/vendors`, auditMiddleware('vendor'), vendorRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/calls`, callRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/transactions`, transactionRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/sharppay`, auditMiddleware('payment'), sharpPayRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/webhooks`, webhooks);
        this.app.use(`/api/${config_1.default.apiVersion}/redFlag`, auditMiddleware('red-flag'), redFlagsRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/audit-logs`, auditLogRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/blog`, auditMiddleware('blog'), blogRoutes);
        this.app.use(`/api/${config_1.default.apiVersion}/app`, appConfigRoutes);
        // ✅ Mount message routes
        this.app.use(`/api/${config_1.default.apiVersion}/messages`, messageRoutes);
        // Coupon routes
        this.app.use(`/api/${config_1.default.apiVersion}/coupons`, couponRoutes);
        // Promo campaign routes
        this.app.use(`/api/${config_1.default.apiVersion}/promo`, auditMiddleware('promo'), promoRoutes);
        // Email marketing (admin) + public unsubscribe page
        this.app.use(`/api/${config_1.default.apiVersion}/email-campaigns`, auditMiddleware('email-campaign'), emailCampaignRoutesModule.default);
        this.app.use(`/api/${config_1.default.apiVersion}/email`, emailCampaignRoutesModule.publicEmailRouter);
        // ✅ Start cron jobs after routes are initialized
        startCronJobs();
    }
    initializeErrorHandling() {
        // Handle 404 errors
        this.app.use(error_1.notFound);
        // Global error handler
        this.app.use(error_1.errorHandler);
    }
    getApp() {
        return this.app;
    }
}
exports.default = new App().getApp();
//# sourceMappingURL=app.js.map