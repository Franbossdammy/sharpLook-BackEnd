import User from '../models/User';
import Transaction, { ITransaction } from '../models/Transaction';
import Withdrawal, { IWithdrawal } from '../models/Withdrawal';
import { NotFoundError, BadRequestError } from '../utils/errors';
import { generateRandomString, parsePaginationParams } from '../utils/helpers';
import { TransactionType, PaymentStatus } from '../types';
import logger from '../utils/logger';
import {
  checkWithdrawalPin,
  closeWithdrawalWithRefund,
  creditWallet,
  debitWalletIfEnough,
} from '../utils/walletSafety';

class WalletService {

  /**
   * Get wallet balance
   */
  public async getBalance(userId: string): Promise<number> {
    const user = await User.findById(userId);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    return user.walletBalance || 0;
  }

  /**
   * Get wallet transactions
   */
  public async getTransactions(
    userId: string,
    filters?: {
      type?: TransactionType;
      status?: PaymentStatus;
      startDate?: Date;
      endDate?: Date;
    },
    page: number = 1,
    limit: number = 20
  ): Promise<{
    transactions: ITransaction[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const { skip } = parsePaginationParams(page, limit);

    const query: any = { user: userId };

    if (filters?.type) {
      query.type = filters.type;
    }

    if (filters?.status) {
      query.status = filters.status;
    }

    if (filters?.startDate || filters?.endDate) {
      query.createdAt = {};
      if (filters.startDate) {
        query.createdAt.$gte = filters.startDate;
      }
      if (filters.endDate) {
        query.createdAt.$lte = filters.endDate;
      }
    }

    const [transactions, total] = await Promise.all([
      Transaction.find(query)
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: -1 })
        .populate('booking', 'service scheduledDate'),
      Transaction.countDocuments(query),
    ]);

    return {
      transactions,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Request withdrawal
 // FIX: Update requestWithdrawal in wallet.service.ts
// The issue is that withdrawalPin is not being selected from the database

/**
 * Request withdrawal
 */
public async requestWithdrawal(
  userId: string,
  data: {
    amount: number;
    bankName: string;
        bankCode: string; // ✅ Get this from frontend

    accountNumber: string;
    accountName: string;
    pin: string;
  }
): Promise<IWithdrawal> {
  // ✅ FIX: Add .select('+withdrawalPin') to include the PIN field
  const user = await User.findById(userId).select('+withdrawalPin');
  
  if (!user) {
    throw new NotFoundError('User not found');
  }

  // Verify withdrawal PIN
  // ✅ Now this check will work correctly
  if (!user.withdrawalPin) {
    throw new BadRequestError('Please set up your withdrawal PIN first');
  }

  await checkWithdrawalPin(user, data.pin, 'Invalid withdrawal PIN.');

  // Check minimum withdrawal
  if (data.amount < 1000) {
    throw new BadRequestError('Minimum withdrawal is ₦1,000');
  }

  // Generate reference
  const reference = `WTH-${Date.now()}-${generateRandomString(8)}`;

  // Calculate withdrawal fee
  const withdrawalFee = 100;
  const netAmount = data.amount - withdrawalFee;

  // Check balance and deduct in one atomic step so two requests sent at the
  // same moment can't both pass the check.
  const debit = await debitWalletIfEnough(userId, data.amount);
  if (!debit) {
    throw new BadRequestError('Insufficient wallet balance');
  }
  const balance = debit.before;

  // Create withdrawal request (money is held until processed)
  let withdrawal: IWithdrawal;
  try {
    withdrawal = await Withdrawal.create({
      user: userId,
      amount: data.amount,
      bankName: data.bankName,
      bankCode: data.bankCode, // ✅ Store it directly

      accountNumber: data.accountNumber,
      accountName: data.accountName,
      reference,
      withdrawalFee,
      netAmount,
      status: 'pending',
      requestedAt: new Date(),
    });
  } catch (err) {
    await creditWallet(userId, data.amount);
    throw err;
  }

  // Create transaction record
  await Transaction.create({
    user: userId,
    type: TransactionType.WITHDRAWAL,
    amount: -data.amount,
    balanceBefore: balance,
    balanceAfter: debit.after,
    status: PaymentStatus.PENDING,
    reference: `TXN-${Date.now()}-${generateRandomString(8)}`,
    description: `Withdrawal to ${data.bankName} - ${data.accountNumber}`,
    withdrawal: withdrawal._id,
  });

  logger.info(`Withdrawal requested: ${reference} by user ${userId}`);

  return withdrawal;
}
  /**
   * Process withdrawal (Admin)
   */
public async processWithdrawal(
  withdrawalId: string,
  adminId: string
): Promise<IWithdrawal> {
  const withdrawal = await Withdrawal.findById(withdrawalId);
  if (!withdrawal) {
    throw new NotFoundError('Withdrawal not found');
  }

  if (withdrawal.status !== 'pending') {
    throw new BadRequestError('Only pending withdrawals can be processed');
  }

  // Manual processing: admin marks withdrawal as completed after making payment manually
  withdrawal.status = 'completed';
  withdrawal.processedBy = adminId as any;
  withdrawal.processedAt = new Date();
  withdrawal.completedAt = new Date();
  await withdrawal.save();

  logger.info(`Withdrawal ${withdrawal.reference} marked as paid by admin ${adminId}`);

  return withdrawal;
}
  /**
   * Reject withdrawal (Admin)
   */
  public async rejectWithdrawal(
    withdrawalId: string,
    adminId: string,
    reason: string
  ): Promise<IWithdrawal> {
    const withdrawal = await Withdrawal.findById(withdrawalId);
    if (!withdrawal) {
      throw new NotFoundError('Withdrawal not found');
    }

    // Check status
    if (withdrawal.status !== 'pending') {
      throw new BadRequestError('Only pending withdrawals can be rejected');
    }

    // Mark rejected + refund exactly once (safe against double clicks)
    const closed = await closeWithdrawalWithRefund(
      withdrawalId,
      'rejected',
      { rejectedAt: new Date(), rejectionReason: reason, processedBy: adminId },
      ['pending']
    );
    if (!closed) {
      throw new BadRequestError('Only pending withdrawals can be rejected');
    }

    logger.info(`Withdrawal rejected: ${closed.withdrawal.reference}`);

    return closed.withdrawal;
  }

  /**
   * Get withdrawal by ID
   */
  public async getWithdrawalById(withdrawalId: string, userId: string): Promise<IWithdrawal> {
    const withdrawal = await Withdrawal.findById(withdrawalId).populate(
      'user',
      'firstName lastName email'
    );

    if (!withdrawal) {
      throw new NotFoundError('Withdrawal not found');
    }

    // Verify ownership (unless admin)
    if (withdrawal.user._id.toString() !== userId) {
      throw new BadRequestError('Not authorized to view this withdrawal');
    }

    return withdrawal;
  }

  /**
   * Get user withdrawals
   */
  public async getUserWithdrawals(
    userId: string,
    page: number = 1,
    limit: number = 10
  ): Promise<{
    withdrawals: IWithdrawal[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const { skip } = parsePaginationParams(page, limit);

    const [withdrawals, total] = await Promise.all([
      Withdrawal.find({ user: userId }).skip(skip).limit(limit).sort({ createdAt: -1 }),
      Withdrawal.countDocuments({ user: userId }),
    ]);

    return {
      withdrawals,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Get all withdrawals (Admin)
   */
  public async getAllWithdrawals(
    filters?: {
      status?: string;
      startDate?: Date;
      endDate?: Date;
    },
    page: number = 1,
    limit: number = 20
  ): Promise<{
    withdrawals: IWithdrawal[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const { skip } = parsePaginationParams(page, limit);

    const query: any = {};

    if (filters?.status) {
      query.status = filters.status;
    }

    if (filters?.startDate || filters?.endDate) {
      query.createdAt = {};
      if (filters.startDate) {
        query.createdAt.$gte = filters.startDate;
      }
      if (filters.endDate) {
        query.createdAt.$lte = filters.endDate;
      }
    }

    const [withdrawals, total] = await Promise.all([
      Withdrawal.find(query)
        .populate('user', 'firstName lastName email vendorProfile')
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: -1 }),
      Withdrawal.countDocuments(query),
    ]);

    return {
      withdrawals,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Get wallet statistics
   */
  public async getWalletStats(userId: string): Promise<any> {
    const balance = await this.getBalance(userId);

    const [totalReceived, totalWithdrawn, pendingWithdrawals] = await Promise.all([
      Transaction.aggregate([
        {
          $match: {
            user: userId as any,
            type: { $in: [TransactionType.BOOKING_PAYMENT, TransactionType.DEPOSIT] },
            status: PaymentStatus.COMPLETED,
          },
        },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Transaction.aggregate([
        {
          $match: {
            user: userId as any,
            type: TransactionType.WITHDRAWAL,
            status: PaymentStatus.COMPLETED,
          },
        },
        { $group: { _id: null, total: { $sum: { $abs: '$amount' } } } },
      ]),
      Withdrawal.aggregate([
        { $match: { user: userId as any, status: 'pending' } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
    ]);

    return {
      balance,
      totalReceived: totalReceived[0]?.total || 0,
      totalWithdrawn: totalWithdrawn[0]?.total || 0,
      pendingWithdrawals: pendingWithdrawals[0]?.total || 0,
    };
  }

}

export default new WalletService();
