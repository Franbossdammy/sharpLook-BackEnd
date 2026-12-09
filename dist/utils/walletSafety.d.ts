import { IWithdrawal } from '../models/Withdrawal';
/**
 * Take money out only if the balance covers it. Returns null when it doesn't.
 */
export declare function debitWalletIfEnough(userId: string, amount: number): Promise<{
    before: number;
    after: number;
} | null>;
/**
 * Add money to a wallet. Returns the new balance (null if the user is gone).
 */
export declare function creditWallet(userId: string, amount: number): Promise<number | null>;
/**
 * Move a withdrawal into a refunded end state ('failed' or 'rejected') and put
 * the money back — exactly once. If another request (admin double-click,
 * Paystack webhook retry, transfer.failed after our own catch block already
 * refunded) got there first, returns null and refunds nothing.
 */
export declare function closeWithdrawalWithRefund(withdrawalId: string, status: 'failed' | 'rejected', fields: Record<string, any>, allowedFrom?: Array<IWithdrawal['status']>): Promise<{
    withdrawal: IWithdrawal;
    newBalance: number | null;
} | null>;
/**
 * Check a withdrawal PIN with lockout: 5 wrong tries locks PIN use for 30
 * minutes. Throws on a wrong or locked PIN; resets the counter on success.
 * `user` must have been loaded with '+withdrawalPin'.
 */
export declare function checkWithdrawalPin(user: {
    _id: any;
    withdrawalPin?: string;
}, pin: string, wrongPinMessage?: string): Promise<void>;
//# sourceMappingURL=walletSafety.d.ts.map