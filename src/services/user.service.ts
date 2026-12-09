import User, { IUser } from '../models/User';
import Product from '../models/Product';
import { NotFoundError, BadRequestError, ConflictError } from '../utils/errors';
import { parsePaginationParams } from '../utils/helpers';
import logger from '../utils/logger';
import { checkWithdrawalPin } from '../utils/walletSafety';
import { VendorType, UserStatus, TopVendorResponse, UserRole } from '../types';
import mongoose from 'mongoose';
import redFlagService from './redFlag.service';
import socketService from '../socket/socket.service';
import notificationHelper from '../utils/notificationHelper';

class UserService {
  /**
   * Get user by ID
   */
  public async getUserById(userId: string): Promise<IUser> {
    const user = await User.findById(userId).populate('referredBy', 'firstName lastName email');

    if (!user) {
      throw new NotFoundError('User not found');
    }

    return user;
  }

  /**
   * Get user profile - with online status update
   */


public async getProfile(userId: string): Promise<IUser> {
  const user = await User.findByIdAndUpdate(
    userId,
    { isOnline: true, lastSeen: new Date() },
    { new: true }
  )
  .select('+withdrawalPin')
  .populate('referredBy', 'firstName lastName email');
  // ✅ NO .lean() - keeps it as Mongoose document

  if (!user) {
    throw new NotFoundError('User not found');
  }

  logger.info(`User online status updated: ${user.email}`);

  // ✅ Just add hasWithdrawalPin - everything else stays intact
  (user as any).hasWithdrawalPin = !!user.withdrawalPin;

  return user;
}
  /**
   * Update user online status
   */
  public async updateOnlineStatus(
    userId: string,
    isOnline: boolean
  ): Promise<void> {
    await User.findByIdAndUpdate(userId, {
      isOnline,
      lastSeen: new Date(),
    });

    logger.info(`User ${userId} online status: ${isOnline}`);
  }

  /**
   * Set user offline
   */
  public async setUserOffline(userId: string): Promise<void> {
    await User.findByIdAndUpdate(userId, {
      isOnline: false,
      lastSeen: new Date(),
    });

    logger.info(`User ${userId} set to offline`);
  }

  /**
   * Update user activity (heartbeat)
   */
  public async updateUserActivity(userId: string): Promise<void> {
    await User.findByIdAndUpdate(userId, {
      isOnline: true,
      lastSeen: new Date(),
    });
  }

  /**
   * Update user profile
   */
  public async updateProfile(
    userId: string,
    updates: {
      firstName?: string;
      lastName?: string;
      phone?: string;
      avatar?: string;
      image?: string;
      location?: {
        type: string;
        coordinates: [number, number];
        address: string;
        city: string;
        state: string;
        country: string;
      };
    }
  ): Promise<IUser> {
    // Check phone uniqueness before updating
    if (updates.phone) {
      const existingPhone = await User.findOne({ phone: updates.phone, _id: { $ne: userId } });
      if (existingPhone) {
        throw new ConflictError('Phone number already in use');
      }
      // Reset phone verification only if number changed
      const current = await User.findById(userId).select('phone');
      if (current && updates.phone !== current.phone) {
        updates = { ...updates };
        await User.findByIdAndUpdate(userId, { $set: { isPhoneVerified: false } });
      }
    }

    // Use $set so only provided fields are touched — avoids triggering
    // required-field validation on fields we're not updating
    const $set: Record<string, unknown> = { isOnline: true, lastSeen: new Date() };
    if (updates.firstName !== undefined) $set.firstName = updates.firstName;
    if (updates.lastName  !== undefined) $set.lastName  = updates.lastName;
    if (updates.phone     !== undefined) $set.phone     = updates.phone;
    if (updates.avatar    !== undefined) $set.avatar    = updates.avatar;
    if (updates.image     !== undefined) $set.image     = updates.image;
    if (updates.location  !== undefined) $set.location  = updates.location;

    const user = await User.findByIdAndUpdate(
      userId,
      { $set },
      { new: true, runValidators: false }
    );

    if (!user) throw new NotFoundError('User not found');

    logger.info(`User profile updated: ${user.email}`);
    return user;
  }

  /**
   * Update user preferences
   */
  public async updatePreferences(
    userId: string,
    preferences: {
      darkMode?: boolean;
      fingerprintEnabled?: boolean;
      notificationsEnabled?: boolean;
      emailNotifications?: boolean;
      pushNotifications?: boolean;
      bookingUpdates?: boolean;
      newMessages?: boolean;
      paymentAlerts?: boolean;
      reminderNotifications?: boolean;
      promotions?: boolean;
    }
  ): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Initialize preferences if not exists
    if (!user.preferences) {
      user.preferences = {
        darkMode: false,
        fingerprintEnabled: false,
        notificationsEnabled: true,
        emailNotifications: true,
        pushNotifications: true,
        bookingUpdates: true,
        newMessages: true,
        paymentAlerts: true,
        reminderNotifications: true,
        promotions: false,
      };
    }

    // Update preferences using spread operator
    user.preferences = {
      ...user.preferences,
      ...preferences,
    };

    // Mark as modified for Mongoose
    user.markModified('preferences');

    // Update activity
    user.lastSeen = new Date();

    await user.save();

    logger.info(`User preferences updated: ${user.email}`);

    return user;
  }

 // UPDATE THESE METHODS IN YOUR user.service.ts FILE

/**
 * Set withdrawal PIN
 */
public async setWithdrawalPin(userId: string, pin: string): Promise<void> {
  if (!/^\d{4,6}$/.test(pin)) {
    throw new BadRequestError('PIN must be 4-6 digits');
  }

  const user = await User.findById(userId).select('+withdrawalPin');

  if (!user) {
    throw new NotFoundError('User not found');
  }

  // If a PIN already exists, tell the caller to use the change flow so
  // they don't accidentally overwrite a PIN they do remember.
  if (user.withdrawalPin) {
    const err: any = new BadRequestError(
      'You already have a withdrawal PIN. Please use the change PIN option instead.'
    );
    err.code = 'PIN_ALREADY_SET';
    throw err;
  }

  user.withdrawalPin = pin; // Will be hashed by pre-save hook
  await user.save();

  logger.info(`Withdrawal PIN set: ${user.email}`);
}

/**
 * Change withdrawal PIN (NEW METHOD - ADD THIS)
 */
public async changeWithdrawalPin(
  userId: string, 
  currentPin: string, 
  newPin: string
): Promise<void> {
  if (!/^\d{4,6}$/.test(newPin)) {
    throw new BadRequestError('New PIN must be 4-6 digits');
  }

  const user = await User.findById(userId).select('+withdrawalPin');

  if (!user) {
    throw new NotFoundError('User not found');
  }

  if (!user.withdrawalPin) {
    throw new BadRequestError('No withdrawal PIN set. Please set a PIN first.');
  }

  // ✅ Verify current PIN
  const bcrypt = require('bcryptjs');
  await checkWithdrawalPin(user, currentPin, 'Current PIN is incorrect.');

  // ✅ Check new PIN is different from current
  const isSameAsOld = await bcrypt.compare(newPin, user.withdrawalPin);
  if (isSameAsOld) {
    throw new BadRequestError('New PIN must be different from current PIN');
  }

  // ✅ Update to new PIN
  user.withdrawalPin = newPin; // Will be hashed by pre-save hook
  await user.save();

  logger.info(`Withdrawal PIN changed: ${user.email}`);
}

/**
 * Verify withdrawal PIN
 */
public async verifyWithdrawalPin(userId: string, pin: string): Promise<boolean> {
  const user = await User.findById(userId).select('+withdrawalPin');

  if (!user) {
    throw new NotFoundError('User not found');
  }

  if (!user.withdrawalPin) {
    throw new BadRequestError('Withdrawal PIN not set');
  }

  try {
    await checkWithdrawalPin(user, pin);
    return true;
  } catch (err: any) {
    if (err?.code === 'PIN_INVALID') return false;
    throw err; // PIN_LOCKED
  }
}
  /**
   * Register as vendor or update vendor profile
   */
  public async becomeVendor(
    userId: string,
    vendorData: {
      businessName: string;
      businessDescription?: string;
      vendorType: VendorType;
      categories?: string[];
      location?: {
        address: string;
        city: string;
        state: string;
        country: string;
        coordinates: [number, number];
      };
      serviceRadius?: number;
      documents?: {
        idCard?: string;
        businessLicense?: string;
        certification?: string[];
      };
    }
  ): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Convert category strings to ObjectIds
    const categoryIds = vendorData.categories
      ? vendorData.categories.map((id) => mongoose.Types.ObjectId.createFromHexString(id))
      : [];

    // Initialize vendor profile
    user.isVendor = true;
    user.vendorProfile = {
      businessName: vendorData.businessName,
      vendorType: vendorData.vendorType,
      categories: categoryIds,
      primaryCategory: categoryIds.length > 0 ? categoryIds[0] : undefined,
      rating: 0,
      totalRatings: 0,
      completedBookings: 0,
      isVerified: false,
      availabilitySchedule: {
        monday: { isAvailable: true, from: '09:00', to: '17:00' },
        tuesday: { isAvailable: true, from: '09:00', to: '17:00' },
        wednesday: { isAvailable: true, from: '09:00', to: '17:00' },
        thursday: { isAvailable: true, from: '09:00', to: '17:00' },
        friday: { isAvailable: true, from: '09:00', to: '17:00' },
        saturday: { isAvailable: true, from: '09:00', to: '17:00' },
        sunday: { isAvailable: false },
      },
    };

    // Add optional fields if provided
    if (vendorData.businessDescription) {
      user.vendorProfile!.businessDescription = vendorData.businessDescription;
    }

    if (vendorData.location) {
      user.vendorProfile!.location = {
        type: 'Point',
        coordinates: vendorData.location.coordinates,
        address: vendorData.location.address,
        city: vendorData.location.city,
        state: vendorData.location.state,
        country: vendorData.location.country,
      };
    }

    if (vendorData.serviceRadius !== undefined) {
      user.vendorProfile!.serviceRadius = vendorData.serviceRadius;
    }

    if (vendorData.documents) {
      user.vendorProfile!.documents = vendorData.documents;
    }

    await user.save();

    logger.info(`User became vendor: ${user.email}`);

    return user;
  }

  /**
   * Update vendor profile
   */
  public async updateVendorProfile(
    userId: string,
    updates: {
      businessName?: string;
      businessDescription?: string;
      vendorType?: VendorType;
      categories?: string[];
      primaryCategory?: string;
      location?: any;
      serviceRadius?: number;
      availabilitySchedule?: any;
      documents?: any;
    }
  ): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    if (!user.isVendor || !user.vendorProfile) {
      throw new BadRequestError('User is not a vendor');
    }

    const { primaryCategory, categories, ...rest } = updates;

    if (categories !== undefined) {
      user.vendorProfile.categories = categories.map((id) =>
        mongoose.Types.ObjectId.createFromHexString(id)
      );
      // If no explicit primaryCategory sent, keep existing or fall back to first
      if (primaryCategory === undefined && !user.vendorProfile.primaryCategory) {
        user.vendorProfile.primaryCategory = user.vendorProfile.categories[0] ?? undefined;
      }
    }

    if (primaryCategory !== undefined) {
      user.vendorProfile.primaryCategory =
        mongoose.Types.ObjectId.createFromHexString(primaryCategory);
    }

    // Update vendor profile
    Object.assign(user.vendorProfile, rest);

    await user.save();

    logger.info(`Vendor profile updated: ${user.email}`);

    return user;
  }

  /**
   * Get all users (admin)
   */
  public async getAllUsers(
    page: number = 1,
    limit: number = 10,
    filters?: {
      role?: string;
      status?: string;
      isVendor?: boolean;
      search?: string;
      dateJoinedFrom?: string;
      dateJoinedTo?: string;
      lastLoginFrom?: string;
      lastLoginTo?: string;
      state?: string;
      minWalletBalance?: number;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    }
  ): Promise<{ users: IUser[]; total: number; page: number; totalPages: number }> {
    const { skip } = parsePaginationParams(page, limit);

    const query: any = {};

    if (filters?.role) query.role = filters.role;
    if (filters?.status) query.status = filters.status;
    if (filters?.isVendor !== undefined) query.isVendor = filters.isVendor;

    if (filters?.search) {
      query.$or = [
        { firstName: { $regex: filters.search, $options: 'i' } },
        { lastName: { $regex: filters.search, $options: 'i' } },
        { email: { $regex: filters.search, $options: 'i' } },
        { phone: { $regex: filters.search, $options: 'i' } },
      ];
    }

    if (filters?.dateJoinedFrom || filters?.dateJoinedTo) {
      query.createdAt = {};
      if (filters.dateJoinedFrom) query.createdAt.$gte = new Date(filters.dateJoinedFrom);
      if (filters.dateJoinedTo) {
        const to = new Date(filters.dateJoinedTo);
        to.setHours(23, 59, 59, 999);
        query.createdAt.$lte = to;
      }
    }

    if (filters?.lastLoginFrom || filters?.lastLoginTo) {
      query.lastLogin = {};
      if (filters.lastLoginFrom) query.lastLogin.$gte = new Date(filters.lastLoginFrom);
      if (filters.lastLoginTo) {
        const to = new Date(filters.lastLoginTo);
        to.setHours(23, 59, 59, 999);
        query.lastLogin.$lte = to;
      }
    }

    if (filters?.state) {
      query.$or = query.$or
        ? [
            ...query.$or,
            { 'location.state': { $regex: filters.state, $options: 'i' } },
            { 'vendorProfile.location.state': { $regex: filters.state, $options: 'i' } },
          ]
        : [
            { 'location.state': { $regex: filters.state, $options: 'i' } },
            { 'vendorProfile.location.state': { $regex: filters.state, $options: 'i' } },
          ];
    }

    if (filters?.minWalletBalance !== undefined) {
      query.walletBalance = { $gte: filters.minWalletBalance };
    }

    const allowedSortFields: Record<string, string> = {
      createdAt: 'createdAt',
      lastLogin: 'lastLogin',
      walletBalance: 'walletBalance',
      firstName: 'firstName',
    };
    const sortField = allowedSortFields[filters?.sortBy || 'createdAt'] || 'createdAt';
    const sortDir = filters?.sortOrder === 'asc' ? 1 : -1;

    const [users, total] = await Promise.all([
      User.find(query).skip(skip).limit(limit).sort({ [sortField]: sortDir }),
      User.countDocuments(query),
    ]);

    return {
      users,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Unlock a locked account (admin)
   */
  public async unlockAccount(userId: string): Promise<IUser> {
    const user = await User.findById(userId);
    if (!user) throw new NotFoundError('User not found');

    await user.updateOne({
      $set: { loginAttempts: 0 },
      $unset: { lockUntil: 1 },
    });

    const updated = await User.findById(userId);
    logger.info(`Account unlocked by admin: ${user.email}`);
    return updated!;
  }

  /**
   * Get vendors with filters and location
   */
  public async getVendors(
    filters?: {
      vendorType?: VendorType;
      category?: string;
      rating?: number;
      location?: {
        latitude: number;
        longitude: number;
        maxDistance?: number;
      };
      search?: string;
      hasServices?: boolean;
      hasImage?: boolean;
    },
    page: number = 1,
    limit: number = 10
  ): Promise<{ vendors: IUser[]; total: number; page: number; totalPages: number }> {
    const { skip } = parsePaginationParams(page, limit);

    // Build query
    const query: any = {
      isVendor: true,
      status: UserStatus.ACTIVE,
      'vendorProfile.isVerified': true,
    };

    if (filters?.hasServices) {
      query['vendorProfile.totalServices'] = { $gt: 0 };
    }

    if (filters?.hasImage) {
      query.$or = [
        { avatar: { $exists: true, $nin: [null, ''] } },
        { 'vendorProfile.profileImage': { $exists: true, $nin: [null, ''] } },
      ];
    }

    if (filters?.vendorType) {
      if (filters.vendorType === 'home_service') {
        query['vendorProfile.vendorType'] = { $in: ['home_service', 'both'] };
      } else if (filters.vendorType === 'in_shop') {
        query['vendorProfile.vendorType'] = { $in: ['in_shop', 'both'] };
      } else {
        query['vendorProfile.vendorType'] = filters.vendorType;
      }
    }

    if (filters?.category) {
      const catId = mongoose.Types.ObjectId.createFromHexString(filters.category);
      query.$or = [
        { 'vendorProfile.primaryCategory': catId },
        { 'vendorProfile.categories': catId },
      ];
    }

    if (filters?.rating) {
      query['vendorProfile.rating'] = { $gte: filters.rating };
    }

    if (filters?.search) {
      if (query.$or) {
        // Combine existing $or (category) with search using $and
        query.$and = [{ $or: query.$or }, { $or: [
          { 'vendorProfile.businessName': { $regex: filters.search, $options: 'i' } },
          { 'vendorProfile.businessDescription': { $regex: filters.search, $options: 'i' } },
        ]}];
        delete query.$or;
      } else {
        query.$or = [
          { 'vendorProfile.businessName': { $regex: filters.search, $options: 'i' } },
          { 'vendorProfile.businessDescription': { $regex: filters.search, $options: 'i' } },
        ];
      }
    }

    let vendors: IUser[];

    // Location-based search
    if (filters?.location) {
      const maxDistance = (filters.location.maxDistance || 10) * 1000;

      vendors = await User.find({
        ...query,
        'vendorProfile.location': {
          $near: {
            $geometry: {
              type: 'Point',
              coordinates: [filters.location.longitude, filters.location.latitude],
            },
            $maxDistance: maxDistance,
          },
        },
      })
        .skip(skip)
        .limit(limit)
        .populate('vendorProfile.categories', 'name icon');
    } else {
      vendors = await User.find(query)
        .skip(skip)
        .limit(limit)
        .sort({ 'vendorProfile.rating': -1, 'vendorProfile.completedBookings': -1 })
        .populate('vendorProfile.categories', 'name icon');
    }

    const total = await User.countDocuments(query);

    return {
      vendors,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  public async getTopVendors(
    limit: number = 10,
    filters?: {
      vendorType?: VendorType;
      category?: string;
      minRating?: number;
      hasServices?: boolean;
    }
  ): Promise<TopVendorResponse[]> {
    // Build query
    const query: any = {
      isVendor: true,
      status: UserStatus.ACTIVE,
      'vendorProfile.isVerified': true,
      'vendorProfile.rating': { $gt: 0 },
    };

    if (filters?.hasServices) {
      query['vendorProfile.totalServices'] = { $gt: 0 };
    }

    if (filters?.vendorType) {
      query['vendorProfile.vendorType'] = filters.vendorType;
    }

    if (filters?.category) {
      query['vendorProfile.primaryCategory'] = mongoose.Types.ObjectId.createFromHexString(
        filters.category
      );
    }

    if (filters?.minRating) {
      query['vendorProfile.rating'] = { $gte: filters.minRating };
    }

    const vendors = await User.find(query)
      .select(
        'firstName lastName avatar isOnline vendorProfile.businessName vendorProfile.businessDescription vendorProfile.profileImage vendorProfile.coverImage vendorProfile.portfolioImages vendorProfile.rating vendorProfile.totalRatings vendorProfile.totalReviews vendorProfile.completedBookings vendorProfile.vendorType vendorProfile.isVerified vendorProfile.location vendorProfile.categories vendorProfile.serviceRadius vendorProfile.totalServices'
      )
      .populate('vendorProfile.categories', 'name icon slug')
      .sort({
        'vendorProfile.rating': -1,
        'vendorProfile.totalRatings': -1,
        'vendorProfile.completedBookings': -1,
      })
      .limit(limit)
      .lean<TopVendorResponse[]>();

    logger.info(`Retrieved ${vendors.length} top vendors`);

    return vendors;
  }

  public async getVendorFullDetails(
    vendorId: string,
    options?: {
      includeServices?: boolean;
      includeReviews?: boolean;
      reviewsLimit?: number;
    }
  ): Promise<{
    vendor: IUser;
    services?: any[];
    reviews?: any[];
    stats: {
      totalServices: number;
      activeServices: number;
      totalReviews: number;
      averageRating: number;
      completedBookings: number;
      responseRate: number;
    };
  }> {
    const {
      includeServices = true,
      includeReviews = true,
      reviewsLimit = 10,
    } = options || {};

    const vendor = await User.findById(vendorId)
      .populate('vendorProfile.categories', 'name icon slug description')
      .lean();

    if (!vendor) {
      throw new NotFoundError('Vendor not found');
    }

    if (!vendor.isVendor || !vendor.vendorProfile) {
      throw new BadRequestError('User is not a vendor');
    }

    const response: any = {
      vendor,
      stats: {
        totalServices: 0,
        activeServices: 0,
        totalReviews: vendor.vendorProfile.totalRatings || 0,
        averageRating: vendor.vendorProfile.rating || 0,
        completedBookings: vendor.vendorProfile.completedBookings || 0,
        responseRate: 95,
      },
    };

    if (includeServices) {
      const Service = require('../models/Service').default;
      
      const services = await Service.find({ vendor: vendorId })
        .populate('category', 'name icon')
        .sort({ createdAt: -1 })
        .lean();

      response.services = services;
      response.stats.totalServices = services.length;
      response.stats.activeServices = services.filter(
        (s: any) => s.isActive !== false
      ).length;
    }

    if (includeReviews) {
      const Review = require('../models/Review').default;
      
      const reviews = await Review.find({ 
        reviewee: vendorId,
        isApproved: true,
        isHidden: false
      })
        .populate('reviewer', 'firstName lastName avatar')
        .populate('booking', 'bookingNumber service scheduledDate')
        .sort({ createdAt: -1 })
        .limit(reviewsLimit)
        .lean();

      response.reviews = reviews;
      response.stats.totalReviews = reviews.length;
    }

    logger.info(`Retrieved full details for vendor: ${vendorId}`);

    return response;
  }

  /**
   * Update user status (admin)
   */
  public async updateUserStatus(userId: string, status: UserStatus): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    user.status = status;
    await user.save();

    logger.info(`User status updated: ${user.email} - ${status}`);

    return user;
  }

  /**
   * Verify vendor (admin)
   */
  public async verifyVendor(userId: string): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    if (!user.isVendor || !user.vendorProfile) {
      throw new BadRequestError('User is not a vendor');
    }

    user.vendorProfile.isVerified = true;
    user.vendorProfile.verificationDate = new Date();

    await user.save();

    logger.info(`Vendor verified: ${user.email}`);

    return user;
  }

  /**
   * Approve vendor KYC (admin)
   */
  public async approveKyc(userId: string): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) throw new NotFoundError('User not found');
    if (!user.isVendor || !user.vendorProfile) throw new BadRequestError('User is not a vendor');
    if (!user.vendorProfile.documents?.idCard) throw new BadRequestError('Vendor has not uploaded an ID document');

    user.vendorProfile.kycStatus = 'approved';
    user.vendorProfile.kycRejectionReason = undefined;

    await user.save();
    logger.info(`KYC approved: ${user.email}`);

    // Real-time socket push so vendor doesn't need to logout
    socketService.sendToUser(userId, 'kyc:status:changed', {
      kycStatus: 'approved',
      message: 'Your verification has been approved!',
    });

    // Push + in-app + email notification
    notificationHelper.notifyKycApproved(userId, user.vendorProfile.businessName).catch(() => {});

    return user;
  }

  /**
   * Reject vendor KYC (admin)
   */
  public async rejectKyc(userId: string, reason: string): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) throw new NotFoundError('User not found');
    if (!user.isVendor || !user.vendorProfile) throw new BadRequestError('User is not a vendor');

    user.vendorProfile.kycStatus = 'rejected';
    user.vendorProfile.kycRejectionReason = reason;

    await user.save();
    logger.info(`KYC rejected: ${user.email} — ${reason}`);

    // Real-time socket push
    socketService.sendToUser(userId, 'kyc:status:changed', {
      kycStatus: 'rejected',
      rejectionReason: reason,
      message: 'Your verification was rejected. Please re-upload valid documents.',
    });

    // Push + in-app + email notification
    notificationHelper.notifyKycRejected(userId, reason).catch(() => {});

    return user;
  }

  /**
   * Allow or revoke vendor KYC edit access (admin)
   */
  public async setKycEditAllowed(userId: string, allowed: boolean): Promise<IUser> {
    const user = await User.findById(userId);
    if (!user) throw new NotFoundError('User not found');
    if (!user.isVendor || !user.vendorProfile) throw new BadRequestError('User is not a vendor');

    user.vendorProfile.kycEditAllowed = allowed;
    await user.save();
    logger.info(`KYC edit access ${allowed ? 'granted' : 'revoked'}: ${user.email}`);
    return user;
  }

  /**
   * Soft delete user
   */
  public async softDeleteUser(userId: string, deletedBy: string): Promise<void> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    user.isDeleted = true;
    user.deletedAt = new Date();
    user.deletedBy = mongoose.Types.ObjectId.createFromHexString(deletedBy);
    user.status = UserStatus.INACTIVE;
    user.refreshToken = undefined;
    user.isOnline = false; // Set offline when deleted

    await user.save();

    logger.info(`User soft deleted: ${user.email}`);
  }

  /**
   * Restore deleted user
   */
  public async restoreUser(userId: string): Promise<IUser> {
    const user = await User.findOne({ _id: userId, isDeleted: true });

    if (!user) {
      throw new NotFoundError('Deleted user not found');
    }

    user.isDeleted = false;
    user.deletedAt = undefined;
    user.deletedBy = undefined;
    user.status = UserStatus.ACTIVE;

    await user.save();

    logger.info(`User restored: ${user.email}`);

    return user;
  }

  /**
   * Get user statistics
   */
  public async getUserStats(userId: string): Promise<any> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    const stats: any = {
      joinedDate: user.createdAt,
      lastLogin: user.lastLogin,
      lastSeen: user.lastSeen,
      isOnline: user.isOnline,
      emailVerified: user.isEmailVerified,
      phoneVerified: user.isPhoneVerified,
    };

    if (user.isVendor && user.vendorProfile) {
      stats.vendorStats = {
        rating: user.vendorProfile.rating,
        totalRatings: user.vendorProfile.totalRatings,
        completedBookings: user.vendorProfile.completedBookings,
        isVerified: user.vendorProfile.isVerified,
      };
    }

    return stats;
  }


    /**
   * Update user location
   */
  public async updateUserLocation(
    userId: string,
    location: {
      type: 'Point';
      coordinates: [number, number];
      address: string;
      city: string;
      state: string;
      country: string;
    }
  ): Promise<IUser> {
    const user = await User.findById(userId);

    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Validate coordinates
    const [longitude, latitude] = location.coordinates;
    if (
      typeof longitude !== 'number' ||
      typeof latitude !== 'number' ||
      longitude < -180 || longitude > 180 ||
      latitude < -90 || latitude > 90
    ) {
      throw new BadRequestError('Invalid coordinates');
    }

    // Update user location
    user.location = {
      type: location.type,
      coordinates: location.coordinates,
      address: location.address,
      city: location.city,
      state: location.state,
      country: location.country,
    };

    // Update activity
    user.lastSeen = new Date();
    await user.save();

    logger.info(`User location updated: ${user.email}`);

    // Fire-and-forget proximity check — never delays the API response
    redFlagService
      .checkProximityOnLocationUpdate(
        userId,
        location.coordinates,
        !!user.isVendor,
        new Date()
      )
      .catch((err) => logger.error('Proximity check error:', err));

    return user;
  }


  /**
   * Get nearby vendors based on user location
   */
  public async getNearbyVendors(
    latitude: number,
    longitude: number,
    maxDistance: number = 10000, // meters
    filters?: {
      vendorType?: VendorType;
      category?: string;
      minRating?: number;
    }
  ): Promise<{
    vendors: any[];
    total: number;
  }> {
    // Build query
    const query: any = {
      isVendor: true,
      'vendorProfile.isVerified': true,
      'vendorProfile.location': {
        $near: {
          $geometry: {
            type: 'Point',
            coordinates: [longitude, latitude]
          },
          $maxDistance: maxDistance
        }
      }
    };

    if (filters?.vendorType) {
      if (filters.vendorType === 'home_service') {
        query['vendorProfile.vendorType'] = { $in: ['home_service', 'both'] };
      } else if (filters.vendorType === 'in_shop') {
        query['vendorProfile.vendorType'] = { $in: ['in_shop', 'both'] };
      } else {
        query['vendorProfile.vendorType'] = filters.vendorType;
      }
    }

    if (filters?.category) {
      query['vendorProfile.primaryCategory'] = mongoose.Types.ObjectId.createFromHexString(
        filters.category
      );
    }

    if (filters?.minRating) {
      query['vendorProfile.rating'] = { $gte: filters.minRating };
    }

    // Find nearby vendors
    const vendors = await User.find(query)
      .select('firstName lastName email phone avatar vendorProfile isOnline lastSeen')
      .populate('vendorProfile.categories', 'name icon')
      .limit(50);

    // Calculate distance for each vendor
    const vendorsWithDistance = vendors.map(vendor => {
      const vendorObj = vendor.toObject();
      
      if (vendor.vendorProfile?.location?.coordinates) {
        const [vLng, vLat] = vendor.vendorProfile.location.coordinates;
        const distance = this.calculateDistance(latitude, longitude, vLat, vLng);
        
        return {
          ...vendorObj,
          distance: Math.round(distance * 100) / 100, // Round to 2 decimal places
        };
      }
      return vendorObj;
    });

    logger.info(`Found ${vendorsWithDistance.length} nearby vendors`);

    return {
      vendors: vendorsWithDistance,
      total: vendorsWithDistance.length,
    };
  }


   /**
   * Calculate distance between two coordinates (Haversine formula)
   */
  private calculateDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number
  ): number {
    const R = 6371; // Earth's radius in kilometers
    const dLat = this.toRadians(lat2 - lat1);
    const dLon = this.toRadians(lon2 - lon1);
    
    const a = 
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.toRadians(lat1)) * Math.cos(this.toRadians(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const distance = R * c;
    
    return distance;
  }

  private toRadians(degrees: number): number {
    return degrees * (Math.PI / 180);
  }

  /**
   * Create admin user
   */
  public async createAdmin(data: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    password: string;
    role: string;
  }, creatorRole: string): Promise<IUser> {
    // Only super_admin can create super_admin
    if (data.role === UserRole.SUPER_ADMIN && creatorRole !== UserRole.SUPER_ADMIN) {
      throw new BadRequestError('Only super admins can create other super admins');
    }

    // Validate role is an admin role
    const adminRoles = [UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.FINANCIAL_ADMIN, UserRole.ANALYTICS_ADMIN, UserRole.SUPPORT];
    if (!adminRoles.includes(data.role as UserRole)) {
      throw new BadRequestError('Invalid admin role');
    }

    // Check if email or phone already exists
    const existing = await User.findOne({
      $or: [{ email: data.email }, { phone: data.phone }],
    });
    if (existing) {
      if (existing.email === data.email) {
        throw new ConflictError('Email already registered');
      }
      throw new ConflictError('Phone number already registered');
    }

    const referralCode = Math.random().toString(36).substring(2, 10).toUpperCase();

    const user = await User.create({
      firstName: data.firstName,
      lastName: data.lastName,
      email: data.email,
      phone: data.phone,
      password: data.password,
      role: data.role,
      isEmailVerified: true,
      status: 'active',
      referralCode,
    });

    logger.info(`Admin user created: ${user.email} with role: ${data.role}`);

    return user;
  }

  /**
   * Update admin user role
   */
  public async updateAdminRole(userId: string, newRole: string, creatorRole: string): Promise<IUser> {
    // Only super_admin can assign super_admin role
    if (newRole === UserRole.SUPER_ADMIN && creatorRole !== UserRole.SUPER_ADMIN) {
      throw new BadRequestError('Only super admins can assign the super admin role');
    }

    // Validate role is an admin role
    const adminRoles = [UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.FINANCIAL_ADMIN, UserRole.ANALYTICS_ADMIN, UserRole.SUPPORT];
    if (!adminRoles.includes(newRole as UserRole)) {
      throw new BadRequestError('Invalid admin role');
    }

    const user = await User.findById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    // Prevent non-super_admin from modifying super_admin users
    if (user.role === UserRole.SUPER_ADMIN && creatorRole !== UserRole.SUPER_ADMIN) {
      throw new BadRequestError('Only super admins can modify other super admin accounts');
    }

    user.role = newRole as UserRole;
    await user.save();

    logger.info(`Admin role updated: ${user.email} -> ${newRole}`);

    return user;
  }

  // ─── Saved / Wishlist ────────────────────────────────────────────────────────

  public async toggleSavedVendor(userId: string, vendorId: string): Promise<{ saved: boolean; totalSaved: number }> {
    const user = await User.findById(userId).select('savedVendors');
    if (!user) throw new NotFoundError('User not found');

    const vendorObjId = new mongoose.Types.ObjectId(vendorId);
    const isSaved = (user.savedVendors || []).some(id => id.toString() === vendorId);

    if (isSaved) {
      await User.findByIdAndUpdate(userId, { $pull: { savedVendors: vendorObjId } });
      return { saved: false, totalSaved: Math.max(0, (user.savedVendors?.length || 0) - 1) };
    } else {
      await User.findByIdAndUpdate(userId, { $addToSet: { savedVendors: vendorObjId } });
      return { saved: true, totalSaved: (user.savedVendors?.length || 0) + 1 };
    }
  }

  public async toggleSavedProduct(userId: string, productId: string): Promise<{ saved: boolean; totalSaved: number }> {
    const user = await User.findById(userId).select('savedProducts');
    if (!user) throw new NotFoundError('User not found');

    const productObjId = new mongoose.Types.ObjectId(productId);
    const isSaved = (user.savedProducts || []).some(id => id.toString() === productId);

    if (isSaved) {
      await User.findByIdAndUpdate(userId, { $pull: { savedProducts: productObjId } });
      return { saved: false, totalSaved: Math.max(0, (user.savedProducts?.length || 0) - 1) };
    } else {
      await User.findByIdAndUpdate(userId, { $addToSet: { savedProducts: productObjId } });
      return { saved: true, totalSaved: (user.savedProducts?.length || 0) + 1 };
    }
  }

  public async getSavedVendors(userId: string, page: number = 1, limit: number = 20) {
    const user = await User.findById(userId).select('savedVendors');
    if (!user) throw new NotFoundError('User not found');

    const total = (user.savedVendors || []).length;
    const skip = (page - 1) * limit;

    const vendors = await User.find({
      _id: { $in: user.savedVendors || [] },
      isVendor: true,
      isDeleted: false,
    })
      .select('firstName lastName avatar vendorProfile')
      .skip(skip)
      .limit(limit)
      .lean();

    return { vendors, total, page, totalPages: Math.ceil(total / limit) };
  }

  public async getSavedProducts(userId: string, page: number = 1, limit: number = 20) {
    const user = await User.findById(userId).select('savedProducts');
    if (!user) throw new NotFoundError('User not found');

    const total = (user.savedProducts || []).length;
    const skip = (page - 1) * limit;

    const products = await Product.find({
      _id: { $in: user.savedProducts || [] },
      isDeleted: false,
    })
      .populate('seller', 'firstName lastName avatar')
      .populate('category', 'name icon')
      .skip(skip)
      .limit(limit)
      .lean();

    return { products, total, page, totalPages: Math.ceil(total / limit) };
  }

  public async getSavedIds(userId: string): Promise<{ savedVendorIds: string[]; savedProductIds: string[] }> {
    const user = await User.findById(userId).select('savedVendors savedProducts');
    if (!user) throw new NotFoundError('User not found');

    return {
      savedVendorIds: (user.savedVendors || []).map(id => id.toString()),
      savedProductIds: (user.savedProducts || []).map(id => id.toString()),
    };
  }
}

export default new UserService();