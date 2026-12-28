import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { DebtPaymentMode } from '../../generated/prisma/enums.js';

const VIETNAM_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface ProportionalShareInput {
  id: string;
  maxAmountVnd: number;
}

export interface CreditPolicyTermInput {
  minUpfrontBps: number;
  depositOnReceiptAllowed: boolean;
  minReceiptDepositBps: number;
  partialCreditAllowed: boolean;
  fullCreditAllowed: boolean;
}

export interface ReceiptBalanceTermsResult {
  paymentMode: DebtPaymentMode;
  upfrontBps: number;
  goodsAmountVnd: number;
  shippingFeeVnd: number;
  upfrontGoodsVnd: number;
  requiredUpfrontTotalVnd: number;
  creditAmountVnd: number;
}

function assertNonNegativeSafeInt(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AppException(
      ErrorCode.INVALID_AMOUNT,
      `${fieldName} phải là số nguyên không âm hợp lệ`,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

/**
 * Phân bổ tỷ lệ tiền VND xác định (deterministic):
 * - Tính phần cơ sở bằng phép chia lấy phần nguyên (tương đương Math.floor).
 * - Phần dư từng 1 VND được phân phối cho các phần có phần dư thập phân lớn nhất,
 *   tie-break theo id tăng dần (ASCII).
 * - Đảm bảo mỗi phần <= maxAmountVnd và tổng khớp chính xác totalAmountVnd.
 */
export function allocateProportionalVnd(
  totalAmountVnd: number,
  shares: ReadonlyArray<ProportionalShareInput>,
): Map<string, number> {
  assertNonNegativeSafeInt(totalAmountVnd, 'totalAmountVnd');

  const result = new Map<string, number>();
  const seenIds = new Set<string>();
  let totalCapacity = 0n;

  for (const share of shares) {
    if (seenIds.has(share.id)) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        `Trùng lặp mã phân bổ "${share.id}"`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    seenIds.add(share.id);
    assertNonNegativeSafeInt(share.maxAmountVnd, `maxAmountVnd(${share.id})`);
    totalCapacity += BigInt(share.maxAmountVnd);
  }

  if (BigInt(totalAmountVnd) > totalCapacity) {
    throw new AppException(
      ErrorCode.INVALID_AMOUNT,
      'Tổng số tiền phân bổ vượt quá tổng giá trị tối đa cho phép',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  if (shares.length === 0 || totalAmountVnd === 0) {
    for (const share of shares) {
      result.set(share.id, 0);
    }
    return result;
  }

  const totalBig = BigInt(totalAmountVnd);
  let allocatedSum = 0;

  const computed = shares.map((share) => {
    const capBig = BigInt(share.maxAmountVnd);
    const numerator = totalBig * capBig;
    // Phép chia BigInt không âm tương đương Math.floor(total * cap / totalCapacity) nhưng chính xác tuyệt đối.
    const base = Number(numerator / totalCapacity);
    const remainderNum = numerator % totalCapacity;
    allocatedSum += base;
    result.set(share.id, base);
    return {
      id: share.id,
      maxAmountVnd: share.maxAmountVnd,
      base,
      remainderNum,
    };
  });

  let remaining = totalAmountVnd - allocatedSum;
  if (remaining > 0) {
    const candidates = computed
      .filter((item) => item.base < item.maxAmountVnd)
      .sort((a, b) => {
        if (a.remainderNum !== b.remainderNum) {
          return a.remainderNum > b.remainderNum ? -1 : 1;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    for (const candidate of candidates) {
      if (remaining === 0) break;
      result.set(candidate.id, candidate.base + 1);
      remaining -= 1;
    }
  }

  return result;
}

/**
 * Cộng termDays ngày lịch theo múi giờ Việt Nam (Asia/Ho_Chi_Minh, +07:00)
 * và đặt mốc cuối ngày 23:59:59.999+07:00 rồi quy đổi về UTC Date.
 */
export function computeVietnamDueAt(recognizedAt: Date, termDays: number): Date {
  if (!(recognizedAt instanceof Date) || Number.isNaN(recognizedAt.getTime())) {
    throw new AppException(
      ErrorCode.INVALID_DUE_DATE,
      'Thời điểm ghi nhận công nợ không hợp lệ',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  if (!Number.isInteger(termDays) || termDays < 0) {
    throw new AppException(
      ErrorCode.INVALID_DUE_DATE,
      'Số ngày kỳ hạn thanh toán không hợp lệ',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  const vnShifted = new Date(recognizedAt.getTime() + VIETNAM_UTC_OFFSET_MS);
  const year = vnShifted.getUTCFullYear();
  const month = vnShifted.getUTCMonth();
  const day = vnShifted.getUTCDate();

  const vnEndOfDayUtcMs =
    Date.UTC(year, month, day + termDays, 23, 59, 59, 999) - VIETNAM_UTC_OFFSET_MS;
  return new Date(vnEndOfDayUtcMs);
}

/**
 * Kiểm tra tỷ lệ trả trước (basis points) so với chính sách tín dụng và tính phần trả trước / mua chịu.
 */
export function computeReceiptBalanceTerms(
  goodsAmountVnd: number,
  shippingFeeVnd: number,
  mode: DebtPaymentMode,
  upfrontBps: number | undefined | null,
  policy?: CreditPolicyTermInput | null,
): ReceiptBalanceTermsResult {
  assertNonNegativeSafeInt(goodsAmountVnd, 'goodsAmountVnd');
  assertNonNegativeSafeInt(shippingFeeVnd, 'shippingFeeVnd');

  if (mode === DebtPaymentMode.FULL_PAYMENT) {
    if (upfrontBps !== undefined && upfrontBps !== null && upfrontBps !== 10000) {
      throw new AppException(
        ErrorCode.INVALID_RATE,
        'Hình thức FULL_PAYMENT yêu cầu tỷ lệ trả trước bằng 10000 bps (100%)',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return {
      paymentMode: mode,
      upfrontBps: 10000,
      goodsAmountVnd,
      shippingFeeVnd,
      upfrontGoodsVnd: goodsAmountVnd,
      requiredUpfrontTotalVnd: goodsAmountVnd + shippingFeeVnd,
      creditAmountVnd: 0,
    };
  }

  if (!policy) {
    throw new AppException(
      ErrorCode.INVALID_POLICY,
      'Cần có chính sách tín dụng hợp lệ cho phương thức thanh toán này',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  let effectiveBps: number;

  if (mode === DebtPaymentMode.FULL_CREDIT) {
    if (!policy.fullCreditAllowed) {
      throw new AppException(
        ErrorCode.INVALID_MODE,
        'Chính sách tín dụng không cho phép hình thức mua chịu toàn bộ (FULL_CREDIT)',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    if (upfrontBps !== undefined && upfrontBps !== null && upfrontBps !== 0) {
      throw new AppException(
        ErrorCode.INVALID_RATE,
        'Hình thức FULL_CREDIT yêu cầu tỷ lệ trả trước bằng 0 bps',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    effectiveBps = 0;
  } else if (mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT) {
    if (!policy.depositOnReceiptAllowed) {
      throw new AppException(
        ErrorCode.INVALID_MODE,
        'Chính sách tín dụng không cho phép hình thức đặt cọc khi nhận hàng (DEPOSIT_ON_RECEIPT)',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    effectiveBps = upfrontBps ?? policy.minReceiptDepositBps;
    if (
      !Number.isInteger(effectiveBps) ||
      effectiveBps < policy.minReceiptDepositBps ||
      effectiveBps >= 10000
    ) {
      throw new AppException(
        ErrorCode.INVALID_RATE,
        `Tỷ lệ đặt cọc phải nằm trong khoảng ${policy.minReceiptDepositBps}..9999 bps`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  } else if (mode === DebtPaymentMode.PARTIAL_CREDIT) {
    if (!policy.partialCreditAllowed) {
      throw new AppException(
        ErrorCode.INVALID_MODE,
        'Chính sách tín dụng không cho phép hình thức mua chịu một phần (PARTIAL_CREDIT)',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    effectiveBps = upfrontBps ?? policy.minUpfrontBps;
    if (
      !Number.isInteger(effectiveBps) ||
      effectiveBps < policy.minUpfrontBps ||
      effectiveBps >= 10000
    ) {
      throw new AppException(
        ErrorCode.INVALID_RATE,
        `Tỷ lệ trả trước phải nằm trong khoảng ${policy.minUpfrontBps}..9999 bps`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  } else {
    throw new AppException(
      ErrorCode.INVALID_MODE,
      'Phương thức thanh toán không hợp lệ',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  const upfrontGoodsVnd = Number((BigInt(goodsAmountVnd) * BigInt(effectiveBps)) / 10000n);
  const isFullCredit = mode === DebtPaymentMode.FULL_CREDIT;
  const requiredUpfrontTotalVnd = isFullCredit ? 0 : upfrontGoodsVnd + shippingFeeVnd;
  const creditAmountVnd = isFullCredit
    ? goodsAmountVnd + shippingFeeVnd
    : goodsAmountVnd - upfrontGoodsVnd;

  return {
    paymentMode: mode,
    upfrontBps: effectiveBps,
    goodsAmountVnd,
    shippingFeeVnd,
    upfrontGoodsVnd,
    requiredUpfrontTotalVnd,
    creditAmountVnd,
  };
}
