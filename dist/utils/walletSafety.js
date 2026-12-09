"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.debitWalletIfEnough = debitWalletIfEnough;
exports.creditWallet = creditWallet;
exports.closeWithdrawalWithRefund = closeWithdrawalWithRefund;
exports.checkWithdrawalPin = checkWithdrawalPin;
const User_1 = __importDefault(require("../models/User"));
const Withdrawal_1 = __importDefault(require("../models/Withdrawal"));
const errors_1 = require("./errors");
/**
 * Wallet changes and withdrawal-PIN checks that must be race-safe.
 *
 * Reading walletBalance, doing maths in JS and calling user.save() lets two
 * concurrent requests both pass the balance check (double withdrawal) or one
 * overwrite the other's change. Everything here is a single atomic update.
 */
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 30;
/**
 * Take money out only if the balance covers it. Returns null when it doesn't.
 */
async function debitWalletIfEnough(userId, amount) {
    if (!(amount > 0))
        throw new errors_1.BadRequestError('Invalid amount');
    const updated = await User_1.default.findOneAndUpdate({ _id: userId, walletBalance: { $gte: amount } }, { $inc: { walletBalance: -amount } }, { new: true, projection: { walletBalance: 1 } });
    if (!updated)
        return null;
    const after = updated.walletBalance || 0;
    return { before: after + amount, after };
}
/**
 * Add money to a wallet. Returns the new balance (null if the user is gone).
 */
async function creditWallet(userId, amount) {
    const updated = await User_1.default.findOneAndUpdate({ _id: userId }, { $inc: { walletBalance: amount } }, { new: true, projection: { walletBalance: 1 } });
    return updated ? updated.walletBalance || 0 : null;
}
/**
 * Move a withdrawal into a refunded end state ('failed' or 'rejected') and put
 * the money back — exactly once. If another request (admin double-click,
 * Paystack webhook retry, transfer.failed after our own catch block already
 * refunded) got there first, returns null and refunds nothing.
 */
async function closeWithdrawalWithRefund(withdrawalId, status, fields, allowedFrom = ['pending', 'processing']) {
    const withdrawal = await Withdrawal_1.default.findOneAndUpdate({ _id: withdrawalId, status: { $in: allowedFrom } }, { $set: { ...fields, status } }, { new: true });
    if (!withdrawal)
        return null;
    const newBalance = await creditWallet(withdrawal.user.toString(), withdrawal.amount);
    return { withdrawal, newBalance };
}
/**
 * Check a withdrawal PIN with lockout: 5 wrong tries locks PIN use for 30
 * minutes. Throws on a wrong or locked PIN; resets the counter on success.
 * `user` must have been loaded with '+withdrawalPin'.
 */
async function checkWithdrawalPin(user, pin, wrongPinMessage = 'Invalid withdrawal PIN. Please try again.') {
    const bcrypt = require('bcryptjs');
    const state = await User_1.default.findById(user._id)
        .select('+withdrawalPinAttempts +withdrawalPinLockedUntil')
        .lean();
    const lockedUntil = state?.withdrawalPinLockedUntil;
    if (lockedUntil && lockedUntil > new Date()) {
        const mins = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60000));
        const err = new errors_1.BadRequestError(`Too many wrong PIN attempts. Please try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
        err.code = 'PIN_LOCKED';
        throw err;
    }
    const ok = user.withdrawalPin ? await bcrypt.compare(String(pin ?? ''), user.withdrawalPin) : false;
    if (ok) {
        if (state?.withdrawalPinAttempts || lockedUntil) {
            await User_1.default.updateOne({ _id: user._id }, { $set: { withdrawalPinAttempts: 0 }, $unset: { withdrawalPinLockedUntil: 1 } });
        }
        return;
    }
    // Count the miss atomically so parallel guesses all count.
    // An expired lock starts a fresh count.
    const expired = lockedUntil && lockedUntil <= new Date();
    const updated = await User_1.default.findOneAndUpdate({ _id: user._id }, expired
        ? { $set: { withdrawalPinAttempts: 1 }, $unset: { withdrawalPinLockedUntil: 1 } }
        : { $inc: { withdrawalPinAttempts: 1 } }, { new: true, projection: { withdrawalPinAttempts: 1 } }).select('+withdrawalPinAttempts');
    const attempts = updated?.get('withdrawalPinAttempts') || 0;
    if (attempts >= MAX_PIN_ATTEMPTS) {
        await User_1.default.updateOne({ _id: user._id }, {
            $set: {
                withdrawalPinAttempts: 0,
                withdrawalPinLockedUntil: new Date(Date.now() + PIN_LOCK_MINUTES * 60000),
            },
        });
        const err = new errors_1.BadRequestError(`Too many wrong PIN attempts. PIN is locked for ${PIN_LOCK_MINUTES} minutes.`);
        err.code = 'PIN_LOCKED';
        throw err;
    }
    const left = MAX_PIN_ATTEMPTS - attempts;
    const err = new errors_1.BadRequestError(`${wrongPinMessage} ${left} attempt${left === 1 ? '' : 's'} left.`);
    err.code = 'PIN_INVALID';
    throw err;
}
//# sourceMappingURL=walletSafety.js.map