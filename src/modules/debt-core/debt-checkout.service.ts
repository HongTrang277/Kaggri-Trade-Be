import { createHash } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CreditAccountStatus, DebtPaymentMode } from '../../generated/prisma/enums.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  CheckoutQuoteContractService,
  type ContractCheckoutQuote,
  type ContractQuoteVendorGroup,
  type PrismaTransactionClient,
} from '../cart/contracts/checkout-quote.contract.js';
import { CreditService } from './credit.service.js';
import { computeReceiptBalanceTerms } from './debt-allocation.util.js';
import type { CheckoutVendorSelectionDto } from './dto/credit.dto.js';
import { SalesPaymentPolicyService } from './sales-payment-policy.service.js';

const { FULL_PAYMENT, DEPOSIT_ON_RECEIPT, PARTIAL_CREDIT, FULL_CREDIT } = DebtPaymentMode;
const modes = [FULL_PAYMENT, DEPOSIT_ON_RECEIPT, PARTIAL_CREDIT, FULL_CREDIT];

type Selection = Pick<CheckoutVendorSelectionDto, 'paymentMode' | 'upfrontBps' | 'policyVersionId'>;
type Confirm = Selection & {
  checkoutQuoteId: string;
  vendorSelections?: CheckoutVendorSelectionDto[];
};

@Injectable()
export class DebtCheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quoteContract: CheckoutQuoteContractService,
    private readonly creditService: CreditService,
    private readonly salesPolicies: SalesPaymentPolicyService,
  ) {}

  async getPaymentOptions(buyerId: string, checkoutQuoteId: string) {
    const quote = await this.quoteContract.getQuoteById(checkoutQuoteId, buyerId, this.prisma);
    if (quote.consumedAt || quote.expiresAt <= new Date()) {
      throw new AppException(ErrorCode.QUOTE_EXPIRED, 'Vui lòng tạo lại báo giá thanh toán', HttpStatus.CONFLICT);
    }

    const vendorGroups = await Promise.all(quote.vendorGroups.map(async (group) => {
      const { sales, account, policyFingerprint, options } = await this.resolveGroup(this.prisma, buyerId, group);
      return {
        vendorGroupId: group.id,
        vendorId: group.vendorId,
        vendorName: group.vendorDisplayName,
        goodsAmountVnd: group.merchandiseSubtotalVnd,
        shippingFeeVnd: group.shippingFeeVnd,
        availableCreditVnd: account?.availableCreditVnd ?? 0,
        storePolicyVersionId: sales.storePolicyVersionId,
        productPolicyRefs: sales.productPolicyRefs,
        policyFingerprint,
        options,
      };
    }));

    return {
      checkoutQuoteId: quote.id,
      goodsAmountVnd: quote.merchandiseSubtotalVnd,
      shippingFeeVnd: quote.shippingFeeVnd,
      totalVnd: quote.totalVnd,
      expiresAt: quote.expiresAt.toISOString(),
      vendorGroups,
    };
  }

  async validateAndPrepareOrderTerms(
    tx: PrismaTransactionClient,
    buyerId: string,
    quote: ContractCheckoutQuote,
    dto: Confirm,
  ) {
    const selections = dto.vendorSelections && new Map(
      dto.vendorSelections.map((selection) => [selection.vendorGroupId, selection]),
    );
    if (selections && (selections.size !== dto.vendorSelections!.length ||
      selections.size !== quote.vendorGroups.length ||
      quote.vendorGroups.some((group) => !selections.has(group.id)))) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Cần chọn phương thức đúng một lần cho từng nhóm đơn', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (!selections && dto.paymentMode !== FULL_PAYMENT) {
      throw new AppException(ErrorCode.POLICY_CHANGED, 'Vui lòng tải lại phương thức thanh toán theo từng nhà cung cấp', HttpStatus.CONFLICT);
    }

    // Serialize confirmation with store and product policy changes for the affected vendors.
    if (selections) {
      const vendorIds = [...new Set(quote.vendorGroups.map((group) => group.vendorId))].sort();
      if (vendorIds.length) {
        const ids = vendorIds.map((id) => Prisma.sql`${id}::uuid`);
        await tx.$executeRaw`SELECT "id" FROM "vendor_profiles" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR SHARE`;
      }
    }

    const vendorOrderTerms = await Promise.all(quote.vendorGroups.map(async (group) => {
      const selection = selections?.get(group.id);
      const mode = selection?.paymentMode ?? dto.paymentMode;
      const resolved = selection ? await this.resolveGroup(tx, buyerId, group, mode !== FULL_PAYMENT) : null;
      const option = resolved?.options.find((candidate) => candidate.mode === mode);
      const scope = { vendorId: group.vendorId, vendorGroupId: group.id };

      if (selection && resolved && option) {
        if (selection.policyFingerprint !== resolved.policyFingerprint[mode === FULL_PAYMENT ? 'fullPayment' : 'credit'] ||
          (selection.policyVersionId ?? null) !== option.policyVersionId) {
          throw new AppException(ErrorCode.POLICY_CHANGED, 'Chính sách thanh toán đã thay đổi, vui lòng xác nhận lại', HttpStatus.CONFLICT, scope);
        }
        if (!option.eligible) {
          const reason = option.blockedReasons[0] ?? 'CREDIT_NOT_APPROVED';
          const code = ErrorCode[reason as keyof typeof ErrorCode] ?? ErrorCode.CREDIT_NOT_APPROVED;
          throw new AppException(code, 'Nhóm đơn không đủ điều kiện dùng phương thức thanh toán đã chọn', HttpStatus.CONFLICT, scope);
        }
      }

      const bps = selection?.upfrontBps ?? dto.upfrontBps;
      const terms = computeReceiptBalanceTerms(
        group.merchandiseSubtotalVnd,
        group.shippingFeeVnd,
        mode,
        bps ?? option?.defaultUpfrontBps,
        option ? this.termInput(option.minUpfrontBps) : null,
      );
      if (option && terms.creditAmountVnd > (resolved?.account?.availableCreditVnd ?? 0)) {
        throw new AppException(ErrorCode.CREDIT_LIMIT_EXCEEDED, 'Không đủ hạn mức của nhà cung cấp này', HttpStatus.CONFLICT, scope);
      }

      const policyVersionId = option?.policyVersionId ?? null;
      const sales = resolved?.sales;
      return {
        vendorGroupId: group.id,
        vendorId: group.vendorId,
        paymentMode: mode,
        upfrontBps: terms.upfrontBps,
        policyVersionId,
        creditAccountId: mode === FULL_PAYMENT ? null : resolved?.account?.id ?? null,
        storePolicyVersionId: sales?.storePolicyVersionId ?? null,
        policyFingerprint: selection?.policyFingerprint ?? null,
        upfrontGoodsVnd: terms.upfrontGoodsVnd,
        upfrontTotalVnd: terms.requiredUpfrontTotalVnd,
        creditAmountVnd: terms.creditAmountVnd,
        termsSnapshot: {
          paymentMode: mode,
          goodsAmountVnd: terms.goodsAmountVnd,
          shippingFeeVnd: terms.shippingFeeVnd,
          requiredUpfrontGoodsVnd: terms.upfrontGoodsVnd,
          requiredUpfrontTotalVnd: terms.requiredUpfrontTotalVnd,
          creditAmountVnd: terms.creditAmountVnd,
          upfrontBps: terms.upfrontBps,
          policyVersionId,
          termDays: option?.effectiveTermDays ?? 0,
          dueAnchor: mode === FULL_PAYMENT ? null : 'ACCEPTED_AT',
          storePolicyVersionId: sales?.storePolicyVersionId ?? null,
          productPolicyRefs: sales?.productPolicyRefs ?? [],
          policyFingerprint: selection?.policyFingerprint ?? null,
          checkoutQuoteId: quote.id,
        },
      };
    }));

    // The existing parent payment integration uses a non-full mode to charge the sum of vendor upfront amounts.
    const creditTerms = vendorOrderTerms.filter((group) => group.paymentMode !== FULL_PAYMENT);
    return {
      paymentMode: creditTerms[0]?.paymentMode ?? FULL_PAYMENT,
      policyVersionId: creditTerms.length === 1 ? creditTerms[0]!.policyVersionId : null,
      requiredUpfrontGoodsVnd: vendorOrderTerms.reduce((total, group) => total + group.upfrontGoodsVnd, 0),
      requiredUpfrontTotalVnd: vendorOrderTerms.reduce((total, group) => total + group.upfrontTotalVnd, 0),
      creditAmountVnd: vendorOrderTerms.reduce((total, group) => total + group.creditAmountVnd, 0),
      vendorOrderTerms,
    };
  }

  private async resolveGroup(
    client: PrismaService | PrismaTransactionClient,
    buyerId: string,
    group: ContractQuoteVendorGroup,
    includeCredit = true,
  ) {
    const [sales, account] = await Promise.all([
      this.salesPolicies.resolveVendorOrderSalesPolicy(client, group.vendorId, group.items.map((item) => item.productId)),
      includeCredit ? this.creditService.getBuyerCreditAccount(buyerId, group.vendorId, client) : null,
    ]);
    const policy = account?.policy;
    const policyFingerprint = {
      fullPayment: sales.policyFingerprint,
      credit: createHash('sha256').update(JSON.stringify([sales.policyFingerprint, policy?.id ?? null])).digest('hex'),
    };

    const options = modes.map((mode) => {
      const supported = sales.supportedModes.includes(mode);
      const isDeposit = mode === DEPOSIT_ON_RECEIPT;
      const isPartial = mode === PARTIAL_CREDIT;
      const isFullPayment = mode === FULL_PAYMENT;
      const policyAllows = isDeposit ? policy?.depositOnReceiptAllowed
        : isPartial ? policy?.partialCreditAllowed : policy?.fullCreditAllowed;
      const effectiveTermDays = isFullPayment || isDeposit ? 0 : Math.min(
        policy?.termDays ?? 0,
        (isPartial ? sales.effectivePartialMaxTermDays : sales.effectiveFullMaxTermDays) ?? 0,
      );
      const minUpfrontBps = isFullPayment ? 10000
        : isDeposit ? Math.max(sales.effectiveReceiptMinBps, policy?.minReceiptDepositBps ?? 0)
        : isPartial ? Math.max(sales.effectivePartialMinUpfrontBps ?? 1, policy?.minUpfrontBps ?? 0) : 0;
      const maxUpfrontBps = isPartial || isDeposit ? 9999 : minUpfrontBps;
      const blockedReasons: string[] = [];
      if (!supported) blockedReasons.push('MODE_NOT_SUPPORTED');
      if (!isFullPayment) {
        blockedReasons.push(...(account?.blockedReasons ?? []));
        if (blockedReasons.length === 0) {
          if (account?.status !== CreditAccountStatus.ACTIVE || !policy?.acceptedAt) {
            blockedReasons.push('CREDIT_NOT_APPROVED');
          } else if (!policyAllows || (!isDeposit && effectiveTermDays <= 0)) {
            blockedReasons.push('MODE_NOT_ALLOWED');
          }
        }
      }

      // Find the lowest ratio that covers the vendor-specific shortfall, using the same rounding as confirm.
      const available = account?.availableCreditVnd ?? 0;
      const goods = group.merchandiseSubtotalVnd;
      const shortfall = Math.max(0, goods - available);
      const requiredBps = goods > 0 ? Number((BigInt(shortfall) * 10000n + BigInt(goods - 1)) / BigInt(goods)) : 0;
      const defaultUpfrontBps = blockedReasons.length === 0 && (isPartial || isDeposit)
        ? Math.min(maxUpfrontBps, Math.max(minUpfrontBps, requiredBps)) : minUpfrontBps;
      const terms = computeReceiptBalanceTerms(goods, group.shippingFeeVnd, mode, defaultUpfrontBps, this.termInput(minUpfrontBps));
      if (blockedReasons.length === 0 && terms.creditAmountVnd > available) {
        blockedReasons.push('CREDIT_LIMIT_EXCEEDED');
      }
      return {
        mode,
        supported,
        eligible: blockedReasons.length === 0,
        blockedReasons,
        minUpfrontBps,
        maxUpfrontBps,
        defaultUpfrontBps,
        upfrontGoodsVnd: terms.upfrontGoodsVnd,
        shippingFeeVnd: terms.shippingFeeVnd,
        payNowVnd: terms.requiredUpfrontTotalVnd,
        remainingGoodsVnd: terms.creditAmountVnd,
        effectiveTermDays,
        dueLabel: isFullPayment ? 'Thanh toán ngay' : isDeposit ? 'Khi nghiệm thu'
          : effectiveTermDays > 0 ? `${effectiveTermDays} ngày sau nghiệm thu` : 'Theo chính sách tín dụng',
        policyVersionId: isFullPayment ? null : policy?.id ?? null,
        policyFingerprint: isFullPayment ? policyFingerprint.fullPayment : policyFingerprint.credit,
      };
    });
    return { sales, account, policyFingerprint, options };
  }

  private termInput(minBps: number) {
    return {
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: minBps,
      partialCreditAllowed: true,
      minUpfrontBps: minBps,
      fullCreditAllowed: true,
    };
  }
}
