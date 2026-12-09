import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import mongoSanitize from 'express-mongo-sanitize';
import hpp from 'hpp';
import config from './config';
import { errorHandler, notFound } from './middlewares/error';
import { apiLimiter } from './middlewares/rateLimit';
import ResponseHandler from './utils/response';

class App {
  public app: Application;

  constructor() {
    this.app = express();
    this.initializeMiddlewares();
    this.initializeRoutes();
    this.initializeErrorHandling();
  }

  private initializeMiddlewares(): void {
    // Trust proxy (must be first on Render/Heroku)
    this.app.set('trust proxy', 1);

    // CORS must be before helmet and all other middlewares
    this.app.use(cors({
      origin: true,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
      optionsSuccessStatus: 200,
    }));

    // Serve WebRTC HTML for mobile app calls (before helmet so CSP doesn't block it)
    this.app.get('/webrtc', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src *; media-src *;");
      res.send(require('./webrtc-page').webrtcPageHtml);
    });

    // Security middlewares
    this.app.use(helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
      contentSecurityPolicy: false,
    }));

    // Body parser middlewares
    // Keep the exact bytes Paystack sent: its webhook signature is computed on
    // the raw body, and re-stringifying the parsed JSON doesn't always match.
    this.app.use(express.json({
      limit: '10mb',
      verify: (req: any, _res, buf) => {
        if (req.originalUrl?.includes('/webhooks/')) req.rawBody = buf;
      },
    }));
    this.app.use(express.urlencoded({ extended: true, limit: '10mb' }));
    this.app.use(cookieParser());

    // Data sanitization against NoSQL query injection
    this.app.use(mongoSanitize());

    // Prevent parameter pollution
    this.app.use(hpp());

    // Compression middleware
    this.app.use(compression());

    // Logging middleware
    if (config.env === 'development') {
      this.app.use(morgan('dev'));
    } else {
      this.app.use(morgan('combined'));
    }

    // Rate limiting
    // Webhooks are signed server-to-server calls — never rate-limit them, or a
    // burst of Paystack retries could drop real payment confirmations.
    this.app.use(`/api/${config.apiVersion}`, (req: Request, res: Response, next) =>
      req.path.startsWith('/webhooks/') ? next() : apiLimiter(req, res, next)
    );
  }

  private initializeRoutes(): void {
    // Health check route
    this.app.get('/health', (_req: Request, res: Response) => {
      ResponseHandler.success(res, 'Server is running', {
        status: 'healthy',
        environment: config.env,
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
      });
    });


    // API welcome route
    this.app.get(`/api/${config.apiVersion}`, (_req: Request, res: Response) => {
      ResponseHandler.success(res, 'Welcome to SharpLook API', {
        version: config.apiVersion,
        description: config.app.description,
        documentation: `${config.urls.backend}/api/${config.apiVersion}/docs`,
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
    const transactionRoutes = require ('./routes/transaction.routes').default;
    const sharpPayRoutes = require ('./routes/sharpPay.routes').default;
    const webhooks = require ('./routes/webhooks.routes').default;
    const redFlagsRoutes = require ('./routes/redFlag.routes').default;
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
    this.app.use(`/api/${config.apiVersion}/auth`, auditMiddleware('auth'), authRoutes);
    this.app.use(`/api/${config.apiVersion}/users`, auditMiddleware('user'), userRoutes);
    this.app.use(`/api/${config.apiVersion}/categories`, auditMiddleware('category'), categoryRoutes);
    this.app.use(`/api/${config.apiVersion}/services`, auditMiddleware('service'), serviceRoutes);
    this.app.use(`/api/${config.apiVersion}/bookings`, auditMiddleware('booking'), bookingRoutes);
    this.app.use(`/api/${config.apiVersion}/payments`, auditMiddleware('payment'), paymentRoutes);
    this.app.use(`/api/${config.apiVersion}/disputes`, auditMiddleware('dispute'), disputeRoutes);
    this.app.use(`/api/${config.apiVersion}/reviews`, auditMiddleware('review'), reviewRoutes);
    this.app.use(`/api/${config.apiVersion}/chat`, chatRoutes);
    this.app.use(`/api/${config.apiVersion}/notifications`, notificationRoutes);
    this.app.use(`/api/${config.apiVersion}/referrals`, auditMiddleware('referral'), referralRoutes);
    this.app.use(`/api/${config.apiVersion}/analytics`, analyticsRoutes);
    this.app.use(`/api/${config.apiVersion}/subscriptions`, auditMiddleware('subscription'), subscriptionRoutes);
    this.app.use(`/api/${config.apiVersion}/offers`, auditMiddleware('offer'), offerRoutes);
    this.app.use(`/api/${config.apiVersion}/products`, auditMiddleware('product'), productRoutes);
    this.app.use(`/api/${config.apiVersion}/orders`, auditMiddleware('order'), OrderRoutes);
    this.app.use(`/api/${config.apiVersion}/disputesProduct`, auditMiddleware('dispute-product'), disputeProductRoutes);
    this.app.use(`/api/${config.apiVersion}/vendorAnalytics`, vendorAnalytics);
    this.app.use(`/api/${config.apiVersion}/vendors`, auditMiddleware('vendor'), vendorRoutes);
    this.app.use(`/api/${config.apiVersion}/calls`, callRoutes);
    this.app.use(`/api/${config.apiVersion}/transactions`, transactionRoutes);
    this.app.use(`/api/${config.apiVersion}/sharppay`, auditMiddleware('payment'), sharpPayRoutes);
    this.app.use(`/api/${config.apiVersion}/webhooks`, webhooks);
    this.app.use(`/api/${config.apiVersion}/redFlag`, auditMiddleware('red-flag'), redFlagsRoutes);

    this.app.use(`/api/${config.apiVersion}/audit-logs`, auditLogRoutes);
    this.app.use(`/api/${config.apiVersion}/blog`, auditMiddleware('blog'), blogRoutes);
    this.app.use(`/api/${config.apiVersion}/app`, appConfigRoutes);

    // ✅ Mount message routes
    this.app.use(`/api/${config.apiVersion}/messages`, messageRoutes);

    // Coupon routes
    this.app.use(`/api/${config.apiVersion}/coupons`, couponRoutes);

    // Promo campaign routes
    this.app.use(`/api/${config.apiVersion}/promo`, auditMiddleware('promo'), promoRoutes);

    // Email marketing (admin) + public unsubscribe page
    this.app.use(`/api/${config.apiVersion}/email-campaigns`, auditMiddleware('email-campaign'), emailCampaignRoutesModule.default);
    this.app.use(`/api/${config.apiVersion}/email`, emailCampaignRoutesModule.publicEmailRouter);

    // ✅ Start cron jobs after routes are initialized
    startCronJobs();
  }

  private initializeErrorHandling(): void {
    // Handle 404 errors
    this.app.use(notFound);

    // Global error handler
    this.app.use(errorHandler);
  }

  public getApp(): Application {
    return this.app;
  }
}

export default new App().getApp();