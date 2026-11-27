import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CreditAccountStatus, DebtPaymentMode } from '../../generated/prisma/enums.js';
import {
  CheckoutQuoteContractService,
  type ContractCheckoutQuote,
  type PrismaTransactionClient,
} from '../cart/contracts/checkout-quote.contract.js';
import { CreditService } from './credit.service.js';
import {
  allocateProportionalVnd,
  computeReceiptBalanceTerms,
  type CreditPolicyTermInput,
} from './debt-allocation.util.js';
import type { CheckoutConfirmDto } from './dto/credit.dto.js';

export interface PaymentOptionItemDto {
  mode: DebtPaymentMode;
  eligible: boolean;
  blockedReasons: string[];
  minUpfrontBps: number;
  maxUpfrontBps: number;
  defaultUpfrontBps: number;
  upfrontGoodsVnd: number;
  shippingFeeVnd: number;
  payNowVnd: number;
  remainingGoodsVnd: number;
  dueLabel: string;
  policyVersionId: string | null;
}

export interface CheckoutPaymentOptionsResponseDto {
  checkoutQuoteId: string;
  goodsAmountVnd: number;
  shippingFeeVnd: number;
  totalVnd: number;
  availableCreditVnd: number;
  expiresAt: string;
  options: PaymentOptionItemDto[];
}

export interface VendorOrderPreparedTerms {
  vendorGroupId: string;
  vendorId: string;
  goodsAmountVnd: number;
  upfrontGoodsVnd: number;
  shippingFeeVnd: number;
  upfrontTotalVnd: number;
  creditAmountVnd: number;
  termsSnapshot: Record<string, unknown>;
}

export interface PreparedOrderTermsResult {
  paymentMode: DebtPaymentMode;
  policyVersionId: string | null;
  upfrontBps: number;
  goodsAmountVnd: number;
  shippingFeeVnd: number;
  requiredUpfrontGoodsVnd: number;
  requiredUpfrontTotalVnd: number;
  creditAmountVnd: number;
  vendorOrderTerms: VendorOrderPreparedTerms[];
}

const ORDERED_MODES: DebtPaymentMode[] = [
  DebtPaymentMode.FULL_PAYMENT,
  DebtPaymentMode.DEPOSIT_ON_RECEIPT,
  DebtPaymentMode.PARTIAL_CREDIT,
  DebtPaymentMode.FULL_CREDIT,
];

@Injectable()
export class DebtCheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quoteContract: CheckoutQuoteContractService,
    private readonly creditService: CreditService,
  ) {}

  /**
   * Tính toán toàn bộ 4 phương án thanh toán (FULL_PAYMENT, DEPOSIT_ON_RECEIPT, PARTIAL_CREDIT, FULL_CREDIT)
   * cho một CheckoutQuote còn hiệu lực của Buyer.
   */
  async getPaymentOptions(
    buyerId: string,
    checkoutQuoteId: string,
  ): Promise<CheckoutPaymentOptionsResponseDto> {
    const quote = await this.quoteContract.getQuoteById(checkoutQuoteId, buyerId, this.prisma);

    if (quote.consumedAt) {
      throw new AppException(
        ErrorCode.CONFLICT,
        'Báo giá này đã được sử dụng để tạo đơn hàng',
        HttpStatus.CONFLICT,
      );
    }

    if (new Date() > quote.expiresAt) {
      throw new AppException(
        ErrorCode.QUOTE_EXPIRED,
        'Báo giá thanh toán đã hết hạn hiệu lực, vui lòng tạo lại preview',
        HttpStatus.CONFLICT,
      );
    }

    const [account, budget] = await Promise.all([
      this.creditService.getBuyerCreditAccount(buyerId),
      this.creditService.getCreditBudget(),
    ]);

    const policy = account.policy;
    const isAccountActive = account.status === CreditAccountStatus.ACTIVE;

    const options: PaymentOptionItemDto[] = ORDERED_MODES.map((mode) => {
      if (mode === DebtPaymentMode.FULL_PAYMENT) {
        const terms = computeReceiptBalanceTerms(
          quote.merchandiseSubtotalVnd,
          quote.shippingFeeVnd,
          DebtPaymentMode.FULL_PAYMENT,
          10000,
          null,
        );
        return {
          mode,
          eligible: true,
          blockedReasons: [],
          minUpfrontBps: 10000,
          maxUpfrontBps: 10000,
          defaultUpfrontBps: 10000,
          upfrontGoodsVnd: terms.upfrontGoodsVnd,
          shippingFeeVnd: terms.shippingFeeVnd,
          payNowVnd: terms.requiredUpfrontTotalVnd,
          remainingGoodsVnd: terms.creditAmountVnd,
          dueLabel: 'Thanh toán ngay',
          policyVersionId: null,
        };
      }

      const blockedReasons: string[] = [...account.blockedReasons];

      const modeAllowedByPolicy =
        policy !== null &&
        ((mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT && policy.depositOnReceiptAllowed) ||
          (mode === DebtPaymentMode.PARTIAL_CREDIT && policy.partialCreditAllowed) ||
          (mode === DebtPaymentMode.FULL_CREDIT && policy.fullCreditAllowed));

      if (!modeAllowedByPolicy && !blockedReasons.includes('CREDIT_NOT_APPROVED')) {
        blockedReasons.push('MODE_NOT_ALLOWED');
      }

      let minBps = 0;
      let maxBps = 0;
      let defaultBps = 0;

      if (mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT) {
        minBps = policy?.minReceiptDepositBps ?? 0;
        maxBps = 9999;
        defaultBps = minBps;
      } else if (mode === DebtPaymentMode.PARTIAL_CREDIT) {
        minBps = policy?.minUpfrontBps ?? 0;
        maxBps = 9999;
        defaultBps = minBps;
      } else {
        minBps = 0;
        maxBps = 0;
        defaultBps = 0;
      }

      // Tính số tiền tham chiếu bằng hàm chuẩn dùng chung
      const indicativePolicy: CreditPolicyTermInput = {
        minUpfrontBps: minBps,
        depositOnReceiptAllowed: true,
        minReceiptDepositBps: minBps,
        partialCreditAllowed: true,
        fullCreditAllowed: true,
      };
      const terms = computeReceiptBalanceTerms(
        quote.merchandiseSubtotalVnd,
        quote.shippingFeeVnd,
        mode,
        defaultBps,
        indicativePolicy,
      );

      if (isAccountActive && terms.creditAmountVnd > account.availableCreditVnd) {
        blockedReasons.push('CREDIT_LIMIT_EXCEEDED');
      }

      if (budget.enabled && terms.creditAmountVnd > budget.availableBudgetVnd) {
        blockedReasons.push('PLATFORM_BUDGET_EXCEEDED');
      }

      let dueLabel = 'Theo chính sách tín dụng';
      if (mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT) {
        dueLabel = 'Khi nghiệm thu';
      } else if (policy) {
        dueLabel =
          policy.termDays === 0 ? 'Khi nghiệm thu' : `${policy.termDays} ngày sau nghiệm thu`;
      }

      return {
        mode,
        eligible: blockedReasons.length === 0,
        blockedReasons,
        minUpfrontBps: minBps,
        maxUpfrontBps: maxBps,
        defaultUpfrontBps: defaultBps,
        upfrontGoodsVnd: terms.upfrontGoodsVnd,
        shippingFeeVnd: terms.shippingFeeVnd,
        payNowVnd: terms.requiredUpfrontTotalVnd,
        remainingGoodsVnd: terms.creditAmountVnd,
        dueLabel,
        policyVersionId: policy?.id ?? null,
      };
    });

    return {
      checkoutQuoteId: quote.id,
      goodsAmountVnd: quote.merchandiseSubtotalVnd,
      shippingFeeVnd: quote.shippingFeeVnd,
      totalVnd: quote.totalVnd,
      availableCreditVnd: account.availableCreditVnd,
      expiresAt: quote.expiresAt.toISOString(),
      options,
    };
  }

  /**
   * Kiểm tra phương thức thanh toán, tỷ lệ trả trước và phiên bản chính sách khi tạo đơn hàng;
   * trả về chi tiết phân bổ tiền trả trước và tiền mua chịu theo từng VendorOrder.
   */
  async validateAndPrepareOrderTerms(
    tx: PrismaTransactionClient,
    buyerId: string,
    quote: ContractCheckoutQuote,
    dto: CheckoutConfirmDto,
  ): Promise<PreparedOrderTermsResult> {
    if (dto.paymentMode === DebtPaymentMode.FULL_PAYMENT) {
      const parentTerms = computeReceiptBalanceTerms(
        quote.merchandiseSubtotalVnd,
        quote.shippingFeeVnd,
        DebtPaymentMode.FULL_PAYMENT,
        dto.upfrontBps,
        null,
      );

      const vendorOrderTerms: VendorOrderPreparedTerms[] = quote.vendorGroups.map((vg) => {
        const upfrontTotalVnd = vg.merchandiseSubtotalVnd + vg.shippingFeeVnd;
        return {
          vendorGroupId: vg.id,
          vendorId: vg.vendorId,
          goodsAmountVnd: vg.merchandiseSubtotalVnd,
          upfrontGoodsVnd: vg.merchandiseSubtotalVnd,
          shippingFeeVnd: vg.shippingFeeVnd,
          upfrontTotalVnd,
          creditAmountVnd: 0,
          termsSnapshot: {
            paymentMode: DebtPaymentMode.FULL_PAYMENT,
            goodsAmountVnd: vg.merchandiseSubtotalVnd,
            shippingFeeVnd: vg.shippingFeeVnd,
            requiredUpfrontGoodsVnd: vg.merchandiseSubtotalVnd,
            requiredUpfrontTotalVnd: upfrontTotalVnd,
            creditAmountVnd: 0,
            upfrontBps: 10000,
            policyVersionId: null,
            termDays: 0,
            dueAnchor: null,
          },
        };
      });

      return {
        paymentMode: DebtPaymentMode.FULL_PAYMENT,
        policyVersionId: null,
        upfrontBps: parentTerms.upfrontBps,
        goodsAmountVnd: parentTerms.goodsAmountVnd,
        shippingFeeVnd: parentTerms.shippingFeeVnd,
        requiredUpfrontGoodsVnd: parentTerms.upfrontGoodsVnd,
        requiredUpfrontTotalVnd: parentTerms.requiredUpfrontTotalVnd,
        creditAmountVnd: 0,
        vendorOrderTerms,
      };
    }

    const account = await tx.creditAccount.findUnique({
      where: { buyerId },
      include: { activePolicyVersion: true },
    });

    if (!account) {
      throw new AppException(
        ErrorCode.CREDIT_NOT_APPROVED,
        'Tài khoản người mua chưa được cấp hạn mức mua chịu',
        HttpStatus.CONFLICT,
      );
    }

    if (account.status === CreditAccountStatus.PENDING_ACCEPTANCE) {
      throw new AppException(
        ErrorCode.POLICY_NOT_ACCEPTED,
        'Bạn cần chấp nhận chính sách tín dụng trước khi đặt đơn mua chịu',
        HttpStatus.CONFLICT,
      );
    }

    if (account.status === CreditAccountStatus.SUSPENDED) {
      throw new AppException(
        ErrorCode.CREDIT_SUSPENDED,
        'Tài khoản mua chịu đang bị tạm đình chỉ',
        HttpStatus.CONFLICT,
      );
    }

    if (account.status !== CreditAccountStatus.ACTIVE) {
      throw new AppException(
        ErrorCode.CREDIT_NOT_APPROVED,
        'Tài khoản mua chịu hiện không hoạt động',
        HttpStatus.CONFLICT,
      );
    }

    const policy = account.activePolicyVersion;
    if (!policy || !policy.acceptedAt) {
      throw new AppException(
        ErrorCode.POLICY_NOT_ACCEPTED,
        'Chính sách tín dụng chưa được chấp nhận',
        HttpStatus.CONFLICT,
      );
    }

    if (dto.policyVersionId && dto.policyVersionId !== policy.id) {
      throw new AppException(
        ErrorCode.SNAPSHOT_CHANGED,
        'Phiên bản chính sách tín dụng đã thay đổi, vui lòng tải lại phương án thanh toán',
        HttpStatus.CONFLICT,
      );
    }

    const now = new Date();
    if (policy.effectiveFrom > now || (policy.effectiveTo && policy.effectiveTo <= now)) {
      throw new AppException(
        ErrorCode.CREDIT_NOT_APPROVED,
        'Chính sách tín dụng hiện không trong thời gian hiệu lực',
        HttpStatus.CONFLICT,
      );
    }

    const parentTerms = computeReceiptBalanceTerms(
      quote.merchandiseSubtotalVnd,
      quote.shippingFeeVnd,
      dto.paymentMode,
      dto.upfrontBps,
      policy,
    );

    const allocatedUpfrontByGroup = allocateProportionalVnd(
      parentTerms.upfrontGoodsVnd,
      quote.vendorGroups.map((vg) => ({
        id: vg.id,
        maxAmountVnd: vg.merchandiseSubtotalVnd,
      })),
    );

    const effectiveTermDays =
      dto.paymentMode === DebtPaymentMode.DEPOSIT_ON_RECEIPT ? 0 : policy.termDays;

    const vendorOrderTerms: VendorOrderPreparedTerms[] = quote.vendorGroups.map((vg) => {
      const upfrontGoodsVnd = allocatedUpfrontByGroup.get(vg.id) ?? 0;
      const upfrontTotalVnd = upfrontGoodsVnd + vg.shippingFeeVnd;
      const creditAmountVnd = vg.merchandiseSubtotalVnd - upfrontGoodsVnd;

      return {
        vendorGroupId: vg.id,
        vendorId: vg.vendorId,
        goodsAmountVnd: vg.merchandiseSubtotalVnd,
        upfrontGoodsVnd,
        shippingFeeVnd: vg.shippingFeeVnd,
        upfrontTotalVnd,
        creditAmountVnd,
        termsSnapshot: {
          paymentMode: dto.paymentMode,
          goodsAmountVnd: vg.merchandiseSubtotalVnd,
          shippingFeeVnd: vg.shippingFeeVnd,
          requiredUpfrontGoodsVnd: upfrontGoodsVnd,
          requiredUpfrontTotalVnd: upfrontTotalVnd,
          creditAmountVnd,
          upfrontBps: parentTerms.upfrontBps,
          policyVersionId: policy.id,
          policyVersionNo: policy.versionNo,
          termDays: effectiveTermDays,
          dueAnchor: policy.dueAnchor,
          overdueBlock: policy.overdueBlock,
          graceMinutes: policy.graceMinutes,
        },
      };
    });

    return {
      paymentMode: dto.paymentMode,
      policyVersionId: policy.id,
      upfrontBps: parentTerms.upfrontBps,
      goodsAmountVnd: parentTerms.goodsAmountVnd,
      shippingFeeVnd: parentTerms.shippingFeeVnd,
      requiredUpfrontGoodsVnd: parentTerms.upfrontGoodsVnd,
      requiredUpfrontTotalVnd: parentTerms.requiredUpfrontTotalVnd,
      creditAmountVnd: parentTerms.creditAmountVnd,
      vendorOrderTerms,
    };
  }
}
