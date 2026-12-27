import { describe, expect, it, vi } from 'vitest';
import { CheckoutType, ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { QuoteFilterStatus } from '../dto/checkout.dto.js';
import { CheckoutService } from './checkout.service.js';

describe('CheckoutService', () => {
  const deliveryAddress = {
    recipientName: 'Nguyễn Văn A',
    recipientPhone: '0901234567',
    province: 'Đà Nẵng',
    ward: 'Hòa Cường',
    addressLine: '123 Đường 2/9',
  };

  const makeService = () => {
    const tx: any = {
      checkoutQuote: {
        create: vi.fn().mockImplementation((args) => ({
          id: `quote-${Math.random().toString().slice(2, 6)}`,
          ...args.data,
        })),
      },
      checkoutQuoteVendorGroup: {
        create: vi.fn().mockImplementation((args) => ({
          id: `vg-${Math.random().toString().slice(2, 6)}`,
          ...args.data,
        })),
      },
      checkoutQuoteItem: {
        create: vi.fn().mockImplementation((args) => ({
          id: `qi-${Math.random().toString().slice(2, 6)}`,
          ...args.data,
        })),
      },
    };

    const prisma: any = {
      cart: { findUnique: vi.fn() },
      cartItem: { findMany: vi.fn() },
      checkoutQuote: {
        findUnique: vi.fn(),
        count: vi.fn(),
        findMany: vi.fn(),
      },
      $transaction: vi.fn(async (arg: any) => {
        if (typeof arg === 'function') {
          return arg(tx);
        }
        return Promise.all(arg);
      }),
    };

    const eligibility: any = {
      getEligibility: vi.fn().mockResolvedValue({ eligible: true }),
    };

    const shippingProvider: any = {
      calculateShippingFee: vi.fn().mockResolvedValue(30000),
    };

    const config: any = {
      get: vi.fn().mockReturnValue(15),
    };

    const service = new CheckoutService(prisma, eligibility, shippingProvider, config);
    return { service, prisma, tx, eligibility, shippingProvider };
  };

  it('từ chối khi giỏ hàng của Buyer đang trống', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue(null);

    await expect(service.preview('b-1', { deliveryAddress })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  describe('báo giá cho kỳ giao định kỳ', () => {
    const product = (onHand: number, preorderEnabled = false) => ({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      preorderEnabled,
      vendor: { id: 'v-1', userId: 'vu-1', displayName: 'Nông trại A' },
      publishedRevision: {
        id: 'rev-2',
        name: 'Xà lách',
        saleUnit: SaleUnit.KG,
        unitPriceVnd: 27000,
        minimumOrderQuantity: new Prisma.Decimal(5),
        category: { isActive: true },
      },
      inventory: { onHandQuantity: new Prisma.Decimal(onHand), reservedQuantity: new Prisma.Decimal(0) },
    });
    const input = { occurrenceId: 'occ-1', productId: 'p-1', quantity: new Prisma.Decimal(10), deliveryAddress };

    it('dùng giá hiện tại, gắn kỳ giao và không tham chiếu giỏ hàng', async () => {
      const { service, prisma, tx } = makeService();
      prisma.product = { findUnique: vi.fn().mockResolvedValue(product(100)) };

      const quote = await service.createRecurringQuote('b-1', input);

      expect(quote).toMatchObject({ checkoutType: CheckoutType.IN_STOCK, merchandiseSubtotalVnd: 270000, totalVnd: 300000 });
      expect(tx.checkoutQuote.create.mock.calls[0][0].data.recurringOccurrenceId).toBe('occ-1');
      expect(tx.checkoutQuoteItem.create.mock.calls[0][0].data.sourceCartItemId).toBeNull();
    });

    it('tính phí vận chuyển từ kho của nhà cung cấp trước khi mở transaction', async () => {
      const { service, prisma, shippingProvider } = makeService();
      const stocked = product(100);
      const warehouse = { district: 'Đông Anh', province: { name: 'Hà Nội' } };
      prisma.product = {
        findUnique: vi.fn().mockResolvedValue({
          ...stocked,
          publishedRevision: { ...stocked.publishedRevision, originProvince: 'Lâm Đồng', warehouse },
        }),
      };

      await service.createRecurringQuote('b-1', input);

      expect(shippingProvider.calculateShippingFee.mock.calls[0][0].items[0]).toMatchObject({ originProvince: 'Hà Nội', originDistrict: 'Đông Anh' });
      expect(shippingProvider.calculateShippingFee.mock.invocationCallOrder[0]).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]);
    });

    it('áp dụng khung giá theo số lượng đặt', async () => {
      const { service, prisma } = makeService();
      const stocked = product(1000);
      const priceTiers = [{ minQuantity: 50, unitPriceVnd: 25000 }, { minQuantity: 200, unitPriceVnd: 22000 }];
      prisma.product = { findUnique: vi.fn().mockResolvedValue({ ...stocked, publishedRevision: { ...stocked.publishedRevision, priceTiers } }) };
      const price = async (quantity: string) =>
        (await service.createRecurringQuote('b-1', { ...input, quantity: new Prisma.Decimal(quantity) })).items[0]!;

      expect(await price('49.999')).toMatchObject({ unitPriceVnd: 27000 });
      expect(await price('50')).toMatchObject({ unitPriceVnd: 25000, lineSubtotalVnd: 1250000 });
      expect(await price('200')).toMatchObject({ unitPriceVnd: 22000, lineSubtotalVnd: 4400000 });
    });

    it('chuyển sang đặt trước hoặc báo thiếu hàng theo tồn kho hiện tại', async () => {
      const { service, prisma } = makeService();
      prisma.product = { findUnique: vi.fn().mockResolvedValueOnce(product(3, true)).mockResolvedValue(product(3)) };

      await expect(service.createRecurringQuote('b-1', input)).resolves.toMatchObject({ checkoutType: CheckoutType.PREORDER });
      await expect(service.createRecurringQuote('b-1', input)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    });

    it('lập lịch được khi tạm hết hàng nhưng vẫn áp dụng số lượng tối thiểu', async () => {
      const { service, prisma } = makeService();
      prisma.product = { findUnique: vi.fn().mockResolvedValue(product(0)) };

      await expect(service.assertOrderable('p-1', 10)).resolves.toMatchObject({ product: { id: 'p-1' }, revision: { id: 'rev-2' } });
      await expect(service.assertOrderable('p-1', 4)).rejects.toMatchObject({ code: 'MINIMUM_ORDER_QUANTITY_NOT_MET' });
    });
  });

  it('từ chối nếu danh sách cartItemIds chứa ID trùng lặp', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });

    await expect(
      service.preview('b-1', { cartItemIds: ['ci-1', 'ci-1'], deliveryAddress }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('từ chối sản phẩm không đủ tồn kho và không cho phép đặt trước (preorderEnabled = false)', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findMany.mockResolvedValue([
      {
        id: 'ci-1',
        quantity: new Prisma.Decimal(10),
        product: {
          id: 'p-1',
          visibility: ProductVisibility.ACTIVE,
          preorderEnabled: false,
          vendor: { id: 'v-1', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-1',
            name: 'Xà lách',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 25000,
            minimumOrderQuantity: new Prisma.Decimal(1),
            category: { isActive: true },
          },
          inventory: {
            onHandQuantity: new Prisma.Decimal(5),
            reservedQuantity: new Prisma.Decimal(0), // Khả dụng 5 < 10 và preorder = false
          },
        },
      },
    ]);

    await expect(service.preview('b-1', { deliveryAddress })).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
  });

  it('từ chối nếu nhà cung cấp của một sản phẩm không đủ điều kiện bán', async () => {
    const { service, prisma, eligibility } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findMany.mockResolvedValue([
      {
        id: 'ci-1',
        quantity: new Prisma.Decimal(2),
        product: {
          id: 'p-1',
          visibility: ProductVisibility.ACTIVE,
          vendor: { id: 'v-1', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-1',
            name: 'Cà chua',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 30000,
            minimumOrderQuantity: new Prisma.Decimal(1),
            category: { isActive: true },
          },
          inventory: { onHandQuantity: new Prisma.Decimal(10), reservedQuantity: new Prisma.Decimal(0) },
        },
      },
    ]);
    eligibility.getEligibility.mockResolvedValue({ eligible: false });

    await expect(service.preview('b-1', { deliveryAddress })).rejects.toMatchObject({
      code: 'VENDOR_NOT_ELIGIBLE',
    });
  });

  it('tạo 1 báo giá IN_STOCK với nhiều nhà cung cấp và phân bổ đúng phí ship từng vendor', async () => {
    const { service, prisma, shippingProvider } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findMany.mockResolvedValue([
      {
        id: 'ci-1',
        quantity: new Prisma.Decimal(5),
        product: {
          id: 'p-1',
          visibility: ProductVisibility.ACTIVE,
          vendor: { id: 'v-1', displayName: 'Vendor A', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-1',
            name: 'Cà chua',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 32000, // 5 * 32000 = 160000
            minimumOrderQuantity: new Prisma.Decimal(1),
            category: { isActive: true },
          },
          inventory: { onHandQuantity: new Prisma.Decimal(100), reservedQuantity: new Prisma.Decimal(0) },
        },
      },
      {
        id: 'ci-2',
        quantity: new Prisma.Decimal(10),
        product: {
          id: 'p-2',
          visibility: ProductVisibility.ACTIVE,
          vendor: { id: 'v-2', displayName: 'Vendor B', userId: 'vu-2' },
          publishedRevision: {
            id: 'rev-2',
            name: 'Rau cải',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 20000, // 10 * 20000 = 200000
            minimumOrderQuantity: new Prisma.Decimal(2),
            category: { isActive: true },
          },
          inventory: { onHandQuantity: new Prisma.Decimal(50), reservedQuantity: new Prisma.Decimal(0) },
        },
      },
    ]);
    shippingProvider.calculateShippingFee.mockResolvedValue(30000); // Mỗi vendor 30000 VND

    const result = await service.preview('b-1', { deliveryAddress });
    expect(result.totalQuotes).toBe(1);
    const quote = result.quotes[0]!;
    expect(quote.checkoutType).toBe(CheckoutType.IN_STOCK);
    expect(quote.vendorGroups.length).toBe(2);
    expect(quote.merchandiseSubtotalVnd).toBe(360000); // 160000 + 200000
    expect(quote.shippingFeeVnd).toBe(60000); // 30000 * 2
    expect(quote.totalVnd).toBe(420000);
  });

  it('tách thành 2 báo giá độc lập khi giỏ hàng kết hợp cả IN_STOCK và PREORDER', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findMany.mockResolvedValue([
      {
        id: 'ci-1',
        quantity: new Prisma.Decimal(5),
        product: {
          id: 'p-1',
          visibility: ProductVisibility.ACTIVE,
          preorderEnabled: false,
          vendor: { id: 'v-1', displayName: 'Vendor A', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-1',
            name: 'Cà chua',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 32000,
            minimumOrderQuantity: new Prisma.Decimal(1),
            category: { isActive: true },
          },
          inventory: { onHandQuantity: new Prisma.Decimal(10), reservedQuantity: new Prisma.Decimal(0) }, // Đủ hàng -> IN_STOCK
        },
      },
      {
        id: 'ci-2',
        quantity: new Prisma.Decimal(20),
        product: {
          id: 'p-2',
          visibility: ProductVisibility.ACTIVE,
          preorderEnabled: true, // Thiếu hàng nhưng preorderEnabled = true -> PREORDER
          vendor: { id: 'v-1', displayName: 'Vendor A', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-2',
            name: 'Gừng sấy khô',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 150000,
            minimumOrderQuantity: new Prisma.Decimal(1),
            category: { isActive: true },
          },
          inventory: { onHandQuantity: new Prisma.Decimal(0), reservedQuantity: new Prisma.Decimal(0) },
        },
      },
    ]);

    const result = await service.preview('b-1', { deliveryAddress });
    expect(result.totalQuotes).toBe(2);
    const types = result.quotes.map((q) => q.checkoutType);
    expect(types).toContain(CheckoutType.IN_STOCK);
    expect(types).toContain(CheckoutType.PREORDER);
  });

  it('kiểm tra quyền sở hữu khi xem chi tiết báo giá', async () => {
    const { service, prisma } = makeService();
    prisma.checkoutQuote.findUnique.mockResolvedValue({
      id: 'q-1',
      buyerId: 'buyer-owner',
      checkoutType: CheckoutType.IN_STOCK,
      deliveryAddressSnapshot: deliveryAddress,
      merchandiseSubtotalVnd: BigInt(100000),
      shippingFeeVnd: BigInt(30000),
      totalVnd: BigInt(130000),
      expiresAt: new Date(Date.now() + 100000),
      consumedAt: null,
      vendorGroups: [],
      items: [],
    });

    // Truy cập bởi buyer khác -> FORBIDDEN
    await expect(service.getQuote('buyer-stranger', 'q-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    // Truy cập bởi chính chủ -> thành công
    const quote = await service.getQuote('buyer-owner', 'q-1');
    expect(quote.id).toBe('q-1');
    expect(quote.isExpired).toBe(false);
    expect(quote.isConsumed).toBe(false);
  });

  it('tính toán tồn kho bằng Prisma.Decimal không bị phân loại sai do số thực (0.3 tồn - 0.1 giữ = 0.2 mua -> IN_STOCK)', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findMany.mockResolvedValue([
      {
        id: 'ci-decimal',
        updatedAt: new Date(),
        quantity: new Prisma.Decimal('0.2'),
        product: {
          id: 'p-1',
          visibility: ProductVisibility.ACTIVE,
          preorderEnabled: false,
          vendor: { id: 'v-1', displayName: 'Vendor A', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-1',
            name: 'Hạt giống',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 500000,
            minimumOrderQuantity: new Prisma.Decimal('0.1'),
            category: { isActive: true },
          },
          inventory: {
            onHandQuantity: new Prisma.Decimal('0.3'),
            reservedQuantity: new Prisma.Decimal('0.1'),
          },
        },
      },
    ]);

    const result = await service.preview('b-1', { deliveryAddress });
    expect(result.totalQuotes).toBe(1);
    expect(result.quotes[0]!.checkoutType).toBe(CheckoutType.IN_STOCK);
    expect(result.quotes[0]!.items[0]!.sourceCartItemId).toBe('ci-decimal');
    expect(result.quotes[0]!.items[0]!.sourceCartItemUpdatedAt).toBeDefined();
  });

  it('lấy danh sách báo giá của Buyer với phân trang và lọc trạng thái ACTIVE, EXPIRED, CONSUMED', async () => {
    const { service, prisma } = makeService();
    const now = new Date();
    const activeQuote = {
      id: 'q-active',
      buyerId: 'b-1',
      checkoutType: CheckoutType.IN_STOCK,
      deliveryAddressSnapshot: deliveryAddress,
      merchandiseSubtotalVnd: BigInt(100000),
      shippingFeeVnd: BigInt(20000),
      totalVnd: BigInt(120000),
      expiresAt: new Date(now.getTime() + 1000000),
      consumedAt: null,
      vendorGroups: [],
      items: [],
    };

    prisma.checkoutQuote.count.mockResolvedValue(1);
    prisma.checkoutQuote.findMany.mockResolvedValue([activeQuote]);

    const res = await service.listQuotes('b-1', { page: 1, limit: 10, status: QuoteFilterStatus.ACTIVE });
    expect(res.total).toBe(1);
    expect(res.items.length).toBe(1);
    expect(res.items[0]!.id).toBe('q-active');
    expect(res.items[0]!.isExpired).toBe(false);
    expect(res.items[0]!.isConsumed).toBe(false);
    expect(res.totalPages).toBe(1);
  });
});
