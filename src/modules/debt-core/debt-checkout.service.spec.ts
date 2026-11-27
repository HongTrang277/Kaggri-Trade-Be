import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/errors/error-code.js';
import {
  CheckoutType,
  CreditAccountStatus,
  CreditApplicationStatus,
  CreditDueAnchor,
  DebtPaymentMode,
} from '../../generated/prisma/enums.js';
import { DebtCheckoutService } from './debt-checkout.service.js';

describe('DebtCheckoutService', () => {
  const sampleQuote = {
    id: 'quote-1',
    buyerId: 'buyer-1',
    checkoutType: CheckoutType.IN_STOCK,
    deliveryAddress: {
      recipientName: 'Nguyen Van A',
      recipientPhone: '0901234567',
      province: 'Da Nang',
      ward: 'Hai Chau 1',
      addressLine: '123 Le Duan',
    },
    merchandiseSubtotalVnd: 10_000_000,
    shippingFeeVnd: 500_000,
    totalVnd: 10_500_000,
    expiresAt: new Date(Date.now() + 10 * 60_000),
    consumedAt: null,
    createdAt: new Date(),
    vendorGroups: [
      {
        id: 'vg-1',
        quoteId: 'quote-1',
        vendorId: 'v-1',
        vendorDisplayName: 'Vendor 1',
        merchandiseSubtotalVnd: 6_000_000,
        shippingFeeVnd: 300_000,
        totalVnd: 6_300_000,
        items: [],
      },
      {
        id: 'vg-2',
        quoteId: 'quote-1',
        vendorId: 'v-2',
        vendorDisplayName: 'Vendor 2',
        merchandiseSubtotalVnd: 4_000_000,
        shippingFeeVnd: 200_000,
        totalVnd: 4_200_000,
        items: [],
      },
    ],
    items: [],
  };

  const makeContext = () => {
    const prisma: any = {
      creditAccount: {
        findUnique: vi.fn(),
      },
    };
    const quoteContract: any = {
      getQuoteById: vi.fn().mockResolvedValue(sampleQuote),
    };
    const creditService: any = {
      getBuyerCreditAccount: vi.fn(),
      getCreditBudget: vi.fn().mockResolvedValue({
        limitAmountVnd: 100_000_000,
        platformExposureVnd: 10_000_000,
        availableBudgetVnd: 90_000_000,
        enabled: true,
      }),
    };

    const service = new DebtCheckoutService(prisma, quoteContract, creditService);
    return { service, prisma, quoteContract, creditService };
  };

  it('getPaymentOptions throws 409 QUOTE_EXPIRED when quote is past expiresAt', async () => {
    const { service, quoteContract } = makeContext();
    quoteContract.getQuoteById.mockResolvedValue({
      ...sampleQuote,
      expiresAt: new Date(Date.now() - 1000),
    });

    await expect(service.getPaymentOptions('buyer-1', 'quote-1')).rejects.toMatchObject({
      code: ErrorCode.QUOTE_EXPIRED,
    });
  });

  it('getPaymentOptions computes all 4 modes with eligibility & blocks based on policy and credit', async () => {
    const { service, creditService } = makeContext();
    creditService.getBuyerCreditAccount.mockResolvedValue({
      id: 'acc-1',
      status: CreditAccountStatus.ACTIVE,
      applicationStatus: CreditApplicationStatus.APPROVED,
      creditLimitVnd: 50_000_000,
      outstandingAmountVnd: 20_000_000,
      reservedAmountVnd: 21_000_000,
      availableCreditVnd: 9_000_000,
      overdueAmountVnd: 0,
      policy: {
        id: 'pol-1',
        versionNo: 1,
        creditLimitVnd: 50_000_000,
        minUpfrontBps: 2000,
        depositOnReceiptAllowed: true,
        minReceiptDepositBps: 3000,
        partialCreditAllowed: true,
        fullCreditAllowed: false,
        allowedModes: [
          DebtPaymentMode.FULL_PAYMENT,
          DebtPaymentMode.DEPOSIT_ON_RECEIPT,
          DebtPaymentMode.PARTIAL_CREDIT,
        ],
        termDays: 30,
        dueAnchor: CreditDueAnchor.ACCEPTED_AT,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
        acceptedAt: '2026-01-02T00:00:00.000Z',
        overdueBlock: true,
        graceMinutes: 0,
      },
      blockedReasons: [],
      allowedActions: ['CHECKOUT'],
      version: 1,
    });

    const res = await service.getPaymentOptions('buyer-1', 'quote-1');

    expect(res.options).toHaveLength(4);

    const fullPay = res.options.find((o) => o.mode === DebtPaymentMode.FULL_PAYMENT)!;
    expect(fullPay.eligible).toBe(true);
    expect(fullPay.payNowVnd).toBe(10_500_000);
    expect(fullPay.remainingGoodsVnd).toBe(0);

    const deposit = res.options.find((o) => o.mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT)!;
    expect(deposit.eligible).toBe(true);
    expect(deposit.upfrontGoodsVnd).toBe(3_000_000);
    expect(deposit.payNowVnd).toBe(3_500_000);
    expect(deposit.remainingGoodsVnd).toBe(7_000_000); // <= 9M availableCredit
    expect(deposit.dueLabel).toBe('Khi nghiệm thu');

    const partial = res.options.find((o) => o.mode === DebtPaymentMode.PARTIAL_CREDIT)!;
    expect(partial.eligible).toBe(true);
    expect(partial.upfrontGoodsVnd).toBe(2_000_000);
    expect(partial.remainingGoodsVnd).toBe(8_000_000); // <= 9M availableCredit
    expect(partial.dueLabel).toBe('30 ngày sau nghiệm thu');

    const fullCredit = res.options.find((o) => o.mode === DebtPaymentMode.FULL_CREDIT)!;
    expect(fullCredit.eligible).toBe(false);
    expect(fullCredit.blockedReasons).toContain('MODE_NOT_ALLOWED');
    expect(fullCredit.blockedReasons).toContain('CREDIT_LIMIT_EXCEEDED'); // 10M > 9M
  });

  it('validateAndPrepareOrderTerms validates policyVersionId and splits upfront goods proportionally', async () => {
    const { service, prisma } = makeContext();
    const policy = {
      id: 'pol-1',
      versionNo: 1,
      creditLimitVnd: 50_000_000n,
      minUpfrontBps: 2000,
      depositOnReceiptAllowed: true,
      minReceiptDepositBps: 3000,
      partialCreditAllowed: true,
      fullCreditAllowed: false,
      termDays: 30,
      dueAnchor: CreditDueAnchor.ACCEPTED_AT,
      effectiveFrom: new Date('2026-01-01T00:00:00Z'),
      effectiveTo: null,
      acceptedAt: new Date('2026-01-02T00:00:00Z'),
      overdueBlock: true,
      graceMinutes: 0,
    };

    prisma.creditAccount.findUnique.mockResolvedValue({
      id: 'acc-1',
      buyerId: 'buyer-1',
      status: CreditAccountStatus.ACTIVE,
      activePolicyVersion: policy,
    });

    const prepared = await service.validateAndPrepareOrderTerms(
      prisma,
      'buyer-1',
      sampleQuote,
      {
        checkoutQuoteId: 'quote-1',
        paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
        upfrontBps: 3000,
        policyVersionId: 'pol-1',
      },
    );

    expect(prepared.requiredUpfrontGoodsVnd).toBe(3_000_000);
    expect(prepared.requiredUpfrontTotalVnd).toBe(3_500_000);
    expect(prepared.creditAmountVnd).toBe(7_000_000);
    expect(prepared.vendorOrderTerms).toHaveLength(2);
    expect(prepared.vendorOrderTerms[0]!.upfrontGoodsVnd).toBe(1_800_000);
    expect(prepared.vendorOrderTerms[0]!.creditAmountVnd).toBe(4_200_000);
    expect(prepared.vendorOrderTerms[1]!.upfrontGoodsVnd).toBe(1_200_000);
    expect(prepared.vendorOrderTerms[1]!.creditAmountVnd).toBe(2_800_000);
    expect(prepared.vendorOrderTerms[0]!.termsSnapshot.termDays).toBe(0);

    await expect(
      service.validateAndPrepareOrderTerms(prisma, 'buyer-1', sampleQuote, {
        checkoutQuoteId: 'quote-1',
        paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT,
        upfrontBps: 3000,
        policyVersionId: 'pol-old',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.SNAPSHOT_CHANGED });
  });
});
