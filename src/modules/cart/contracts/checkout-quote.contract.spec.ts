import { describe, expect, it, vi } from 'vitest';
import { CheckoutType, ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { CheckoutQuoteContractService } from './checkout-quote.contract.js';

describe('CheckoutQuoteContractService', () => {
  const makeService = () => {
    const prisma: any = {
      checkoutQuote: {
        findUnique: vi.fn(),
        updateMany: vi.fn(),
      },
      product: {
        findUnique: vi.fn(),
      },
    };

    const eligibility: any = {
      getEligibility: vi.fn().mockResolvedValue({ eligible: true }),
    };

    const service = new CheckoutQuoteContractService(prisma, eligibility);
    return { service, prisma, eligibility };
  };

  const sampleQuote = {
    id: 'quote-1',
    buyerId: 'buyer-1',
    checkoutType: CheckoutType.IN_STOCK,
    deliveryAddressSnapshot: {
      recipientName: 'A',
      recipientPhone: '0901',
      province: 'DN',
      ward: 'HC',
      addressLine: '123',
    },
    merchandiseSubtotalVnd: BigInt(100000),
    shippingFeeVnd: BigInt(30000),
    totalVnd: BigInt(130000),
    expiresAt: new Date(Date.now() + 600000), // Còn hạn
    consumedAt: null,
    createdAt: new Date(),
    vendorGroups: [],
    items: [
      {
        id: 'qi-1',
        quoteId: 'quote-1',
        vendorGroupId: 'vg-1',
        productId: 'p-1',
        vendorId: 'v-1',
        publishedRevisionId: 'rev-1',
        productNameSnapshot: 'Cà chua',
        saleUnitSnapshot: SaleUnit.KG,
        unitPriceVnd: BigInt(30000),
        quantity: new Prisma.Decimal(2),
        minimumOrderQuantitySnapshot: new Prisma.Decimal(1),
        lineSubtotalVnd: BigInt(60000),
        availabilityAtPreview: CheckoutType.IN_STOCK,
      },
    ],
  };

  it('báo lỗi khi báo giá đã được sử dụng (consumedAt !== null)', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue({
      ...sampleQuote,
      consumedAt: new Date(),
    });

    await expect(service.validateQuoteForOrderCreation('quote-1', 'buyer-1')).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('báo lỗi khi báo giá đã hết hạn (expired)', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue({
      ...sampleQuote,
      expiresAt: new Date(Date.now() - 1000), // Đã hết hạn
    });

    await expect(service.validateQuoteForOrderCreation('quote-1', 'buyer-1')).rejects.toMatchObject({
      code: 'CHECKOUT_QUOTE_EXPIRED',
    });
  });

  it('đối chiếu giá theo khung số lượng của dòng báo giá', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue(sampleQuote);
    const product = (minQuantity: number) => ({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      publishedRevisionId: 'rev-1',
      vendor: { id: 'v-1', userId: 'vu-1' },
      publishedRevision: { id: 'rev-1', unitPriceVnd: 35000, priceTiers: [{ minQuantity, unitPriceVnd: 30000 }], category: { isActive: true } },
      inventory: { onHandQuantity: new Prisma.Decimal(10), reservedQuantity: new Prisma.Decimal(0) },
    });

    prisma.product.findUnique.mockResolvedValue(product(2));
    await expect(service.validateQuoteForOrderCreation('quote-1', 'buyer-1')).resolves.toMatchObject({ id: 'quote-1' });
    prisma.product.findUnique.mockResolvedValue(product(3));
    await expect(service.validateQuoteForOrderCreation('quote-1', 'buyer-1')).rejects.toMatchObject({ code: 'PRODUCT_PRICE_CHANGED' });
  });

  it('báo lỗi nếu giá sản phẩm đã được Admin duyệt tăng/giảm so với lúc tạo báo giá', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue(sampleQuote);
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      publishedRevisionId: 'rev-1',
      vendor: { id: 'v-1', userId: 'vu-1' },
      publishedRevision: {
        id: 'rev-1',
        unitPriceVnd: 35000, // Giá trong revision hiện tại đã đổi thành 35,000 khác 30,000 trong quote
        category: { isActive: true },
      },
      inventory: { onHandQuantity: new Prisma.Decimal(10), reservedQuantity: new Prisma.Decimal(0) },
    });

    await expect(service.validateQuoteForOrderCreation('quote-1', 'buyer-1')).rejects.toMatchObject({
      code: 'PRODUCT_PRICE_CHANGED',
    });
  });

  it('báo lỗi nếu tồn kho khả dụng hiện tại không còn đủ cho đơn IN_STOCK', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue(sampleQuote);
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      publishedRevisionId: 'rev-1',
      vendor: { id: 'v-1', userId: 'vu-1' },
      publishedRevision: {
        id: 'rev-1',
        unitPriceVnd: 30000,
        category: { isActive: true },
      },
      inventory: {
        onHandQuantity: new Prisma.Decimal(2),
        reservedQuantity: new Prisma.Decimal(1), // Khả dụng = 1 < số lượng yêu cầu 2
      },
    });

    await expect(service.validateQuoteForOrderCreation('quote-1', 'buyer-1')).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
  });

  it('xác thực thành công và trả về contract quote hoàn chỉnh cho Module 5', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue(sampleQuote);
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      publishedRevisionId: 'rev-1',
      vendor: { id: 'v-1', userId: 'vu-1' },
      publishedRevision: {
        id: 'rev-1',
        unitPriceVnd: 30000,
        category: { isActive: true },
      },
      inventory: {
        onHandQuantity: new Prisma.Decimal(10),
        reservedQuantity: new Prisma.Decimal(0),
      },
    });

    const validated = await service.validateQuoteForOrderCreation('quote-1', 'buyer-1');
    expect(validated.id).toBe('quote-1');
    expect(validated.checkoutType).toBe(CheckoutType.IN_STOCK);
    expect(validated.items.length).toBe(1);
  });

  it('đánh dấu quote đã sử dụng nguyên tử (markQuoteConsumed)', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.updateMany.mockResolvedValue({ count: 1 });

    await service.markQuoteConsumed('quote-1');
    expect(prisma.checkoutQuote.updateMany).toHaveBeenCalledWith({
      where: { id: 'quote-1', consumedAt: null },
      data: expect.objectContaining({ consumedAt: expect.any(Date) }),
    });
  });

  it('captures preorder lead time on the validated item and its vendor group', async () => {
    const { service, prisma } = makeService();
    const preorderItem = { ...sampleQuote.items[0]!, availabilityAtPreview: CheckoutType.PREORDER };
    prisma.checkoutQuote.findUnique.mockResolvedValue({
      ...sampleQuote, checkoutType: CheckoutType.PREORDER, items: [preorderItem],
      vendorGroups: [{ id: 'vg-1', vendorId: 'v-1', items: [preorderItem] }],
    });
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1', visibility: ProductVisibility.ACTIVE, publishedRevisionId: 'rev-1',
      vendor: { id: 'v-1', userId: 'vu-1' },
      publishedRevision: { id: 'rev-1', unitPriceVnd: 30000, category: { isActive: true } },
      preorderEnabled: true, preorderLeadDays: 14,
    });
    const validated = await service.validateQuoteForOrderCreation('quote-1', 'buyer-1');
    expect(validated.items[0]?.preorderLeadDaysAtOrder).toBe(14);
    expect(validated.vendorGroups[0]?.items[0]?.preorderLeadDaysAtOrder).toBe(14);
  });
});
