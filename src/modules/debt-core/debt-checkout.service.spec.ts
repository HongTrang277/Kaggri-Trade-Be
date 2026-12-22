import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '../../common/errors/error-code.js';
import {
  CheckoutType,
  CreditAccountStatus,
  CreditApplicationStatus,
  CreditDueAnchor,
  DebtPaymentMode,
} from '../../generated/prisma/enums.js';
import type { SalesPaymentPolicyService } from './sales-payment-policy.service.js';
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
      $executeRaw: vi.fn(),
      creditAccount: {
        findUnique: vi.fn(),
      },
    };
    const quoteContract: any = {
      getQuoteById: vi.fn().mockResolvedValue(sampleQuote),
    };
    const creditService: any = {
      getBuyerCreditAccount: vi.fn(),
    };
    const sales = {
      resolveVendorOrderSalesPolicy: vi.fn(async () => ({
        storePolicyVersionId: 'store-policy',
        productPolicyRefs: [],
        policyFingerprint: 'store-fingerprint',
        supportedModes: [DebtPaymentMode.FULL_PAYMENT, DebtPaymentMode.DEPOSIT_ON_RECEIPT, DebtPaymentMode.PARTIAL_CREDIT],
        effectiveReceiptMinBps: 3000,
        effectivePartialMinUpfrontBps: 2000,
        effectivePartialMaxTermDays: 30,
        effectiveFullMaxTermDays: null,
      })),
    } as unknown as SalesPaymentPolicyService;
    const service = new DebtCheckoutService(prisma, quoteContract, creditService, sales);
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

    expect(res.vendorGroups[0]!.options).toHaveLength(4);

    const fullPay = res.vendorGroups[0]!.options.find((o) => o.mode === DebtPaymentMode.FULL_PAYMENT)!;
    expect(fullPay.eligible).toBe(true);
    expect(fullPay.payNowVnd).toBe(6_300_000);
    expect(fullPay.remainingGoodsVnd).toBe(0);

    const deposit = res.vendorGroups[0]!.options.find((o) => o.mode === DebtPaymentMode.DEPOSIT_ON_RECEIPT)!;
    expect(deposit.eligible).toBe(true);
    expect(deposit.upfrontGoodsVnd).toBe(1_800_000);
    expect(deposit.payNowVnd).toBe(2_100_000);
    expect(deposit.remainingGoodsVnd).toBe(4_200_000); // <= 9M availableCredit
    expect(deposit.dueLabel).toBe('Khi nghiệm thu');

    const partial = res.vendorGroups[0]!.options.find((o) => o.mode === DebtPaymentMode.PARTIAL_CREDIT)!;
    expect(partial.eligible).toBe(true);
    expect(partial.upfrontGoodsVnd).toBe(1_200_000);
    expect(partial.remainingGoodsVnd).toBe(4_800_000); // <= 9M availableCredit
    expect(partial.dueLabel).toBe('30 ngày sau nghiệm thu');

    const fullCredit = res.vendorGroups[0]!.options.find((o) => o.mode === DebtPaymentMode.FULL_CREDIT)!;
    expect(fullCredit.eligible).toBe(false);
    expect(fullCredit.supported).toBe(false);
    expect(fullCredit.blockedReasons).toEqual(['MODE_NOT_SUPPORTED']);
  });

  it('rejects a stale per-vendor policy fingerprint before confirming the order', async () => {
    const { service, prisma } = makeContext();
    await expect(service.validateAndPrepareOrderTerms(prisma, 'buyer-1', sampleQuote, {
      checkoutQuoteId: 'quote-1',
      paymentMode: DebtPaymentMode.FULL_PAYMENT,
      vendorSelections: sampleQuote.vendorGroups.map((group) => ({
        vendorGroupId: group.id,
        paymentMode: DebtPaymentMode.FULL_PAYMENT,
        policyFingerprint: 'obsolete-fingerprint',
      })),
    })).rejects.toMatchObject({ code: ErrorCode.POLICY_CHANGED });
  });
});
