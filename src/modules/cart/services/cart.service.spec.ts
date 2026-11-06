import { describe, expect, it, vi } from 'vitest';
import { ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { CartService } from './cart.service.js';

describe('CartService', () => {
  const makeService = () => {
    const prisma: any = {
      cart: {
        findUnique: vi.fn(),
        create: vi.fn(),
      },
      cartItem: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        deleteMany: vi.fn(),
      },
      product: {
        findUnique: vi.fn(),
      },
    };

    const eligibility: any = {
      getEligibility: vi.fn().mockResolvedValue({ eligible: true }),
      assertCanSell: vi.fn().mockResolvedValue(undefined),
    };

    const service = new CartService(prisma, eligibility);
    return { service, prisma, eligibility };
  };

  it('tạo mới giỏ hàng duy nhất nếu buyer chưa có', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue(null);
    prisma.cart.create.mockResolvedValue({ id: 'cart-1', buyerId: 'buyer-1' });

    const cart = await service.getOrCreateCart('buyer-1');
    expect(cart.id).toBe('cart-1');
    expect(prisma.cart.create).toHaveBeenCalledWith({ data: { buyerId: 'buyer-1' } });
  });

  it('thêm sản phẩm hợp lệ vào giỏ hàng', async () => {
    const { service, prisma, eligibility } = makeService();
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      sku: 'SKU-TOMATO',
      visibility: ProductVisibility.ACTIVE,
      vendor: { id: 'v-1', userId: 'v-user-1' },
      publishedRevision: {
        id: 'rev-1',
        saleUnit: SaleUnit.KG,
        unitPriceVnd: 35000,
        minimumOrderQuantity: new Prisma.Decimal(2),
        category: { isActive: true },
      },
    });
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findUnique.mockResolvedValue(null);
    prisma.cartItem.create.mockResolvedValue({ id: 'ci-1' });
    prisma.cartItem.findMany.mockResolvedValue([]);

    await service.addToCart('b-1', { productId: 'p-1', quantity: 2.5 });
    expect(eligibility.assertCanSell).toHaveBeenCalledWith('v-user-1');
    expect(prisma.cartItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cartId: 'cart-1', productId: 'p-1', quantity: new Prisma.Decimal(2.5) }),
      }),
    );
  });

  it('cộng dồn số lượng khi thêm sản phẩm đã có trong giỏ', async () => {
    const { service, prisma } = makeService();
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      vendor: { id: 'v-1', userId: 'v-user-1' },
      publishedRevision: {
        id: 'rev-1',
        saleUnit: SaleUnit.KG,
        unitPriceVnd: 35000,
        category: { isActive: true },
      },
    });
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findUnique.mockResolvedValue({ id: 'ci-1', quantity: new Prisma.Decimal(3) });
    prisma.cartItem.update.mockResolvedValue({ id: 'ci-1' });
    prisma.cartItem.findMany.mockResolvedValue([]);

    await service.addToCart('b-1', { productId: 'p-1', quantity: 2 });
    expect(prisma.cartItem.update).toHaveBeenCalledWith({
      where: { id: 'ci-1' },
      data: { quantity: new Prisma.Decimal(5) },
    });
  });

  it('từ chối số lượng thập phân đối với đơn vị không thể chia nhỏ (BOX, BAG, PIECE)', async () => {
    const { service, prisma } = makeService();
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      vendor: { id: 'v-1', userId: 'v-user-1' },
      publishedRevision: {
        id: 'rev-1',
        saleUnit: SaleUnit.BOX,
        unitPriceVnd: 100000,
        category: { isActive: true },
      },
    });
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findUnique.mockResolvedValue(null);

    await expect(service.addToCart('b-1', { productId: 'p-1', quantity: 1.5 })).rejects.toMatchObject({
      code: 'INVALID_QUANTITY',
    });
  });

  it('cho phép số lượng tối đa 3 chữ số thập phân đối với KG', () => {
    const { service } = makeService();
    expect(service.validateQuantityPrecision(SaleUnit.KG, 0.125)).toBe(true);
    expect(service.validateQuantityPrecision(SaleUnit.KG, 0.1234)).toBe(false);
  });

  it('từ chối thêm sản phẩm nếu nhà cung cấp chưa đủ điều kiện bán', async () => {
    const { service, prisma, eligibility } = makeService();
    prisma.product.findUnique.mockResolvedValue({
      id: 'p-1',
      visibility: ProductVisibility.ACTIVE,
      vendor: { id: 'v-1', userId: 'v-user-1' },
      publishedRevision: { category: { isActive: true } },
    });
    eligibility.assertCanSell.mockRejectedValue(new Error('Vendor not eligible'));

    await expect(service.addToCart('b-1', { productId: 'p-1', quantity: 1 })).rejects.toThrow('Vendor not eligible');
  });

  it('cập nhật số lượng của cart item hợp lệ', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findFirst.mockResolvedValue({
      id: 'ci-1',
      cartId: 'cart-1',
      product: { publishedRevision: { saleUnit: SaleUnit.KG } },
    });
    prisma.cartItem.update.mockResolvedValue({ id: 'ci-1' });
    prisma.cartItem.findMany.mockResolvedValue([]);

    await service.updateCartItem('b-1', 'ci-1', { quantity: 10 });
    expect(prisma.cartItem.update).toHaveBeenCalledWith({
      where: { id: 'ci-1' },
      data: { quantity: new Prisma.Decimal(10) },
    });
  });

  it('báo lỗi CART_ITEM_NOT_FOUND khi cập nhật dòng không tồn tại trong giỏ của Buyer', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findFirst.mockResolvedValue(null);

    await expect(service.updateCartItem('b-1', 'not-exist', { quantity: 5 })).rejects.toMatchObject({
      code: 'CART_ITEM_NOT_FOUND',
    });
  });

  it('xóa dòng sản phẩm và làm sạch giỏ hàng', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findFirst.mockResolvedValue({ id: 'ci-1', cartId: 'cart-1' });
    prisma.cartItem.delete.mockResolvedValue({ id: 'ci-1' });
    prisma.cartItem.findMany.mockResolvedValue([]);

    await service.removeCartItem('b-1', 'ci-1');
    expect(prisma.cartItem.delete).toHaveBeenCalledWith({ where: { id: 'ci-1' } });

    await service.clearCart('b-1');
    expect(prisma.cartItem.deleteMany).toHaveBeenCalledWith({ where: { cartId: 'cart-1' } });
  });

  it('tính toán tiền làm tròn HALF_UP và phát hiện vấn đề MOQ/tồn kho trong giỏ hàng', async () => {
    const { service, prisma } = makeService();
    prisma.cart.findUnique.mockResolvedValue({ id: 'cart-1', buyerId: 'b-1' });
    prisma.cartItem.findMany.mockResolvedValue([
      {
        id: 'ci-1',
        quantity: new Prisma.Decimal(1.5),
        product: {
          id: 'p-1',
          sku: 'SKU-1',
          slug: 'ca-chua',
          visibility: ProductVisibility.ACTIVE,
          preorderEnabled: false,
          vendor: { id: 'v-1', displayName: 'Nông trại A', userId: 'vu-1' },
          publishedRevision: {
            id: 'rev-1',
            name: 'Cà chua',
            saleUnit: SaleUnit.KG,
            unitPriceVnd: 33333,
            minimumOrderQuantity: new Prisma.Decimal(5), // Không đạt MOQ vì mua 1.5 < 5
            category: { isActive: true },
            images: [],
          },
          inventory: {
            onHandQuantity: new Prisma.Decimal(10),
            reservedQuantity: new Prisma.Decimal(2), // Khả dụng = 8 >= 1.5
          },
        },
      },
    ]);

    const result = await service.getCart('b-1');
    expect(result.items.length).toBe(1);
    const item = result.items[0]!;
    expect(item.lineSubtotalVnd).toBe(50000); // 33333 * 1.5 = 49999.5 -> làm tròn thành 50000
    expect(item.isValidForCheckout).toBe(false);
    expect(item.validationIssues).toContain('MINIMUM_ORDER_QUANTITY_NOT_MET');
  });
});
