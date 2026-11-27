import { describe, expect, it } from 'vitest';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { DebtPaymentMode } from '../../generated/prisma/enums.js';
import {
  allocateProportionalVnd,
  computeReceiptBalanceTerms,
  computeVietnamDueAt,
} from './debt-allocation.util.js';

describe('debt-allocation.util', () => {
  describe('allocateProportionalVnd', () => {
    it('allocates proportionally and distributes remainder by largest fraction then ascending id', () => {
      // Total 100 across 3 equal shares (1000 each): 33.333 each -> base 33, remainder 1 -> tie-break ascending id ('a')
      const result = allocateProportionalVnd(100, [
        { id: 'c', maxAmountVnd: 1000 },
        { id: 'a', maxAmountVnd: 1000 },
        { id: 'b', maxAmountVnd: 1000 },
      ]);

      expect(result.get('a')).toBe(34);
      expect(result.get('b')).toBe(33);
      expect(result.get('c')).toBe(33);
      expect([...result.values()].reduce((s, v) => s + v, 0)).toBe(100);
    });

    it('prioritizes largest fractional remainder over lexicographical id', () => {
      // Total 10 across caps 3 (3/10*10=3.0), 3 (3/10*10=3.0), 4 (4/10*10=4.0) -> exact
      // Total 10 across caps 1, 2, 7 -> 10/10=1,2,7
      // Total 5 across caps 2, 3, 4 (total cap 9):
      // a(cap=2): 10/9 = 1 rem 1
      // b(cap=3): 15/9 = 1 rem 6
      // c(cap=4): 20/9 = 2 rem 2
      // base sum = 4, remaining = 1 -> goes to b (largest remainder 6/9)
      const result = allocateProportionalVnd(5, [
        { id: 'a', maxAmountVnd: 2 },
        { id: 'b', maxAmountVnd: 3 },
        { id: 'c', maxAmountVnd: 4 },
      ]);

      expect(result.get('a')).toBe(1);
      expect(result.get('b')).toBe(2);
      expect(result.get('c')).toBe(2);
    });

    it('clamps every share <= maxAmountVnd when total equals total capacity', () => {
      const result = allocateProportionalVnd(10_000_000, [
        { id: 'vo-1', maxAmountVnd: 6_000_000 },
        { id: 'vo-2', maxAmountVnd: 0 },
        { id: 'vo-3', maxAmountVnd: 4_000_000 },
      ]);

      expect(result.get('vo-1')).toBe(6_000_000);
      expect(result.get('vo-2')).toBe(0);
      expect(result.get('vo-3')).toBe(4_000_000);
    });

    it('returns zeros when totalAmountVnd is 0', () => {
      const result = allocateProportionalVnd(0, [
        { id: 'vo-1', maxAmountVnd: 5_000_000 },
        { id: 'vo-2', maxAmountVnd: 3_000_000 },
      ]);

      expect(result.get('vo-1')).toBe(0);
      expect(result.get('vo-2')).toBe(0);
    });

    it('throws INVALID_AMOUNT if totalAmountVnd exceeds total capacity', () => {
      expect(() =>
        allocateProportionalVnd(1001, [
          { id: 'vo-1', maxAmountVnd: 500 },
          { id: 'vo-2', maxAmountVnd: 500 },
        ]),
      ).toThrowError(AppException);
    });
  });

  describe('computeVietnamDueAt', () => {
    it('computes 23:59:59.999+07:00 after adding calendar days in Asia/Ho_Chi_Minh', () => {
      // 2026-11-27T10:00:00.000Z = 2026-11-27 17:00:00+07:00 (same VN calendar day Nov 27)
      // + 30 days = 2026-12-27 23:59:59.999+07:00 = 2026-12-27T16:59:59.999Z
      const due = computeVietnamDueAt(new Date('2026-11-27T10:00:00.000Z'), 30);
      expect(due.toISOString()).toBe('2026-12-27T16:59:59.999Z');
    });

    it('uses Vietnam local date when UTC time is >= 17:00 (already next day in +07:00)', () => {
      // 2026-11-27T18:00:00.000Z = 2026-11-28 01:00:00+07:00 (VN day Nov 28)
      // + 7 days = 2026-12-05 23:59:59.999+07:00 = 2026-12-05T16:59:59.999Z
      const due = computeVietnamDueAt(new Date('2026-11-27T18:00:00.000Z'), 7);
      expect(due.toISOString()).toBe('2026-12-05T16:59:59.999Z');
    });

    it('rejects negative termDays with INVALID_DUE_DATE', () => {
      try {
        computeVietnamDueAt(new Date(), -1);
        expect.fail('Should throw');
      } catch (err) {
        expect(err).toBeInstanceOf(AppException);
        expect((err as AppException).code).toBe(ErrorCode.INVALID_DUE_DATE);
      }
    });
  });

  describe('computeReceiptBalanceTerms', () => {
    const policy = {
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: true,
    };

    it('computes FULL_PAYMENT with 100% goods + shipping upfront and 0 credit', () => {
      const res = computeReceiptBalanceTerms(10_000_000, 500_000, DebtPaymentMode.FULL_PAYMENT, undefined, null);
      expect(res.upfrontBps).toBe(10000);
      expect(res.upfrontGoodsVnd).toBe(10_000_000);
      expect(res.requiredUpfrontTotalVnd).toBe(10_500_000);
      expect(res.creditAmountVnd).toBe(0);
    });

    it('computes DEPOSIT_ON_RECEIPT using default minReceiptDepositBps and custom bps', () => {
      const def = computeReceiptBalanceTerms(10_000_000, 500_000, DebtPaymentMode.DEPOSIT_ON_RECEIPT, undefined, policy);
      expect(def.upfrontBps).toBe(3000);
      expect(def.upfrontGoodsVnd).toBe(3_000_000);
      expect(def.requiredUpfrontTotalVnd).toBe(3_500_000);
      expect(def.creditAmountVnd).toBe(7_000_000);

      const custom = computeReceiptBalanceTerms(10_000_000, 500_000, DebtPaymentMode.DEPOSIT_ON_RECEIPT, 4500, policy);
      expect(custom.upfrontGoodsVnd).toBe(4_500_000);
      expect(custom.requiredUpfrontTotalVnd).toBe(5_000_000);
      expect(custom.creditAmountVnd).toBe(5_500_000);
    });

    it('rejects DEPOSIT_ON_RECEIPT upfrontBps below policy minReceiptDepositBps', () => {
      try {
        computeReceiptBalanceTerms(10_000_000, 500_000, DebtPaymentMode.DEPOSIT_ON_RECEIPT, 2500, policy);
        expect.fail('Should throw');
      } catch (err) {
        expect((err as AppException).code).toBe(ErrorCode.INVALID_RATE);
      }
    });

    it('computes PARTIAL_CREDIT and FULL_CREDIT and rejects disallowed modes', () => {
      const partial = computeReceiptBalanceTerms(10_000_000, 500_000, DebtPaymentMode.PARTIAL_CREDIT, 2000, policy);
      expect(partial.upfrontGoodsVnd).toBe(2_000_000);
      expect(partial.creditAmountVnd).toBe(8_000_000);

      const fullCredit = computeReceiptBalanceTerms(10_000_000, 500_000, DebtPaymentMode.FULL_CREDIT, 0, policy);
      expect(fullCredit.upfrontGoodsVnd).toBe(0);
      expect(fullCredit.requiredUpfrontTotalVnd).toBe(500_000);
      expect(fullCredit.creditAmountVnd).toBe(10_000_000);

      try {
        computeReceiptBalanceTerms(
          10_000_000,
          500_000,
          DebtPaymentMode.FULL_CREDIT,
          0,
          { ...policy, fullCreditAllowed: false },
        );
        expect.fail('Should throw');
      } catch (err) {
        expect((err as AppException).code).toBe(ErrorCode.INVALID_MODE);
      }
    });
  });
});
