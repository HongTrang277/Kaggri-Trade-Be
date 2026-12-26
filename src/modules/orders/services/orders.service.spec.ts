import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  CheckoutType,
  ParentOrderStatus,
  PaymentStatus,
  SaleUnit,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  const makeService = () => {
    const prisma: any = {
      orderIdempotencyRecord: {
        findUnique: vi.fn(),
        create: vi.fn(),
      },
      cart: {
        findUnique: vi.fn(),
      },
      cartItem: {
        deleteMany: vi.fn(),
      },
      parentOrder: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        update: vi.fn(),
      },
      vendorOrder: {
        updateMany: vi.fn(),
      },
      orderStatusHistory: {
        create: vi.fn(),
      },
      $transaction: vi.fn().mockImplementation(async (cb) => {
        const tx: any = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          parentOrder: {
            create: vi.fn().mockImplementation(({ data }) =>
              Promise.resolve({
                id: 'po-1',
                ...data,
              }),
            ),
            update: vi.fn().mockResolvedValue({ id: 'po-1' }),
            findUnique: vi.fn(),
          },
          vendorOrder: {
            create: vi.fn().mockImplementation(({ data }) =>
              Promise.resolve({
                id: 'vo-1',
                ...data,
              }),
            ),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          orderItem: {
            create: vi.fn().mockImplementation(({ data }) =>
              Promise.resolve({
                id: 'oi-1',
                ...data,
              }),
            ),
          },
          orderStatusHistory: {
            create: vi.fn().mockResolvedValue({ id: 'osh-1' }),
          },
          cart: {
            findUnique: vi.fn().mockResolvedValue({ id: 'cart-1' }),
          },
          cartItem: {
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          orderIdempotencyRecord: {
            create: vi.fn().mockResolvedValue({ id: 'rec-1' }),
          },
        };
        return cb(tx);
      }),
    };

    const quoteContract: any = {
      validateQuoteForOrderCreation: vi.fn(),
      markQuoteConsumed: vi.fn(),
    };

    const reservationService: any = {
      reserveStock: vi.fn().mockResolvedValue({ id: 'res-1' }),
      releaseReservationsForOrder: vi.fn().mockResolvedValue(1),
    };

    const orderNumberGen: any = {
      generateParentOrderNumber: vi.fn().mockReturnValue('PO-20261106-0001'),
      generateVendorOrderNumber: vi.fn().mockReturnValue('VO-20261106-0001-01'),
    };

    const config = new ConfigService({
      ORDER_PAYMENT_TTL_MINUTES: 15,
      ORDER_CONFIRMATION_TTL_HOURS: 24,
    });

    const service = new OrdersService(prisma, quoteContract, reservationService, orderNumberGen, config);

    return { service, prisma, quoteContract, reservationService, orderNumberGen };
  };

  const sampleStockQuote = {
    id: 'quote-stock-1',
    buyerId: 'b-1',
    checkoutType: CheckoutType.IN_STOCK,
    deliveryAddress: {
      recipientName: 'Nguyen Van A',
      recipientPhone: '0901234567',
      province: 'Da Nang',
      ward: 'Hai Chau 1',
      addressLine: '123 Le Duan',
    },
    merchandiseSubtotalVnd: 100000,
    shippingFeeVnd: 30000,
    totalVnd: 130000,
    expiresAt: new Date(Date.now() + 600000),
    consumedAt: null,
    items: [
      {
        id: 'qi-1',
        quoteId: 'quote-stock-1',
        vendorGroupId: 'vg-1',
        productId: 'p-1',
        vendorId: 'v-1',
        publishedRevisionId: 'rev-1',
        productNameSnapshot: 'Cà chua Đà Lạt',
        saleUnitSnapshot: SaleUnit.KG,
        unitPriceVnd: 50000,
        quantity: new Prisma.Decimal(2),
        minimumOrderQuantitySnapshot: new Prisma.Decimal(1),
        lineSubtotalVnd: 100000,
        availabilityAtPreview: CheckoutType.IN_STOCK,
      },
    ],
    vendorGroups: [
      {
        id: 'vg-1',
        quoteId: 'quote-stock-1',
        vendorId: 'v-1',
        vendorDisplayName: 'Nông trại Đà Lạt',
        merchandiseSubtotalVnd: 100000,
        shippingFeeVnd: 30000,
        totalVnd: 130000,
        items: [
          {
            id: 'qi-1',
            quoteId: 'quote-stock-1',
            vendorGroupId: 'vg-1',
            productId: 'p-1',
            vendorId: 'v-1',
            publishedRevisionId: 'rev-1',
            productNameSnapshot: 'Cà chua Đà Lạt',
            saleUnitSnapshot: SaleUnit.KG,
            unitPriceVnd: 50000,
            quantity: new Prisma.Decimal(2),
            minimumOrderQuantitySnapshot: new Prisma.Decimal(1),
            lineSubtotalVnd: 100000,
            availabilityAtPreview: CheckoutType.IN_STOCK,
          },
        ],
      },
    ],
  };

  it('tạo đơn hàng IN_STOCK: chuyển trạng thái PENDING_PAYMENT, giữ tồn kho nguyên tử', async () => {
    const { service, prisma, quoteContract, reservationService } = makeService();

    prisma.orderIdempotencyRecord.findUnique.mockResolvedValue(null);
    quoteContract.validateQuoteForOrderCreation.mockResolvedValue(sampleStockQuote);

    // Mock getOrderDetails call at the end of createOrder
    prisma.parentOrder.findUnique.mockResolvedValue({
      id: 'po-1',
      orderNumber: 'PO-20261106-0001',
      buyerId: 'b-1',
      status: ParentOrderStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      checkoutType: CheckoutType.IN_STOCK,
      merchandiseSubtotalVnd: BigInt(100000),
      shippingFeeVnd: BigInt(30000),
      totalVnd: BigInt(130000),
      deliveryAddressSnapshot: sampleStockQuote.deliveryAddress,
      paymentExpiresAt: new Date(),
      confirmationExpiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      vendorOrders: [
        {
          id: 'vo-1',
          orderNumber: 'VO-20261106-0001-01',
          parentOrderId: 'po-1',
          vendorId: 'v-1',
          status: VendorOrderStatus.PENDING_PAYMENT,
          merchandiseSubtotalVnd: BigInt(100000),
          shippingFeeVnd: BigInt(30000),
          totalVnd: BigInt(130000),
          vendor: { id: 'v-1', displayName: 'Nông trại Đà Lạt' },
          items: [],
          statusHistory: [],
        },
      ],
      statusHistory: [],
    });

    const result = await service.createOrder('b-1', 'idem-key-1', {
      checkoutQuoteId: 'quote-stock-1',
    });

    expect(result.id).toBe('po-1');
    expect(reservationService.reserveStock).toHaveBeenCalledTimes(1);
    expect(quoteContract.markQuoteConsumed).toHaveBeenCalledWith('quote-stock-1', expect.anything());
    expect(prisma.$transaction).toHaveBeenCalled();
  });

  it('đơn định kỳ: chốt kỳ giao trong transaction và không đụng tới giỏ hàng', async () => {
    const { service, prisma, quoteContract } = makeService();
    prisma.orderIdempotencyRecord.findUnique.mockResolvedValue(null);
    quoteContract.validateQuoteForOrderCreation.mockResolvedValue({ ...sampleStockQuote, recurringOccurrenceId: 'occ-1' });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const cartFindUnique = vi.fn();
    const run = prisma.$transaction.getMockImplementation();
    prisma.$transaction.mockImplementation((cb: any) =>
      run((tx: any) => cb({ ...tx, recurringOrderOccurrence: { updateMany }, cart: { findUnique: cartFindUnique } })),
    );
    vi.spyOn(service, 'getBuyerOrderDetail').mockResolvedValue({ id: 'po-1' } as any);

    await service.createOrder('b-1', 'idem-recurring', { checkoutQuoteId: 'quote-stock-1' });

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'occ-1', status: 'AWAITING_BUYER' }),
        data: { status: 'ORDERED', parentOrderId: 'po-1' },
      }),
    );
    expect(cartFindUnique).not.toHaveBeenCalled();
  });

  it('đơn định kỳ: từ chối khi kỳ giao đã được đặt, bỏ qua hoặc quá hạn', async () => {
    const { service, prisma, quoteContract, reservationService } = makeService();
    prisma.orderIdempotencyRecord.findUnique.mockResolvedValue(null);
    quoteContract.validateQuoteForOrderCreation.mockResolvedValue({ ...sampleStockQuote, recurringOccurrenceId: 'occ-1' });
    const run = prisma.$transaction.getMockImplementation();
    prisma.$transaction.mockImplementation((cb: any) =>
      run((tx: any) => cb({ ...tx, recurringOrderOccurrence: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) } })),
    );

    await expect(service.createOrder('b-1', 'idem-recurring', { checkoutQuoteId: 'quote-stock-1' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(reservationService.reserveStock).not.toHaveBeenCalled();
    expect(quoteContract.markQuoteConsumed).not.toHaveBeenCalled();
  });

  it('xử lý Idempotency Key: trả về đơn đã tạo nếu lặp lại cùng key và payload', async () => {
    const { service, prisma } = makeService();

    const dto = { checkoutQuoteId: 'quote-stock-1' };
    const hash = createHash('sha256')
      .update(JSON.stringify({ buyerId: 'b-1', checkoutQuoteId: dto.checkoutQuoteId }))
      .digest('hex');

    prisma.orderIdempotencyRecord.findUnique.mockResolvedValue({
      id: 'idrec-1',
      key: 'idem-key-dup',
      buyerId: 'b-1',
      requestHash: hash,
      parentOrderId: 'po-existing',
    });

    prisma.parentOrder.findUnique.mockResolvedValue({
      id: 'po-existing',
      orderNumber: 'PO-20261106-0001',
      buyerId: 'b-1',
      status: ParentOrderStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      checkoutType: CheckoutType.IN_STOCK,
      merchandiseSubtotalVnd: BigInt(100000),
      shippingFeeVnd: BigInt(30000),
      totalVnd: BigInt(130000),
      deliveryAddressSnapshot: sampleStockQuote.deliveryAddress,
      paymentExpiresAt: new Date(),
      confirmationExpiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      vendorOrders: [],
      statusHistory: [],
    });

    const result = await service.createOrder('b-1', 'idem-key-dup', dto);

    expect(result.id).toBe('po-existing');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('ném lỗi IDEMPOTENCY_CONFLICT khi dùng lại Idempotency Key nhưng khác payload', async () => {
    const { service, prisma } = makeService();

    prisma.orderIdempotencyRecord.findUnique.mockResolvedValue({
      id: 'idrec-1',
      key: 'idem-key-conflict',
      buyerId: 'b-1',
      requestHash: 'different-hash',
      parentOrderId: 'po-existing',
    });

    await expect(
      service.createOrder('b-1', 'idem-key-conflict', {
        checkoutQuoteId: 'quote-stock-1',
      }),
    ).rejects.toThrow('Idempotency-Key đã được sử dụng cho một yêu cầu khác');
  });

  it('người mua hủy đơn hàng: chuyển sang CANCELLED và giải phóng kho đã giữ', async () => {
    const { service, prisma, reservationService } = makeService();

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            buyerId: 'b-1',
            status: ParentOrderStatus.PENDING_PAYMENT,
            paymentStatus: PaymentStatus.PENDING,
          }),
          update: vi.fn().mockResolvedValue({ id: 'po-1' }),
          findUniqueOrThrow: vi.fn().mockResolvedValue({
            id: 'po-1',
            orderNumber: 'PO-20261106-0001',
            buyerId: 'b-1',
            status: ParentOrderStatus.CANCELLED,
            paymentStatus: PaymentStatus.PENDING,
            checkoutType: CheckoutType.IN_STOCK,
            merchandiseSubtotalVnd: BigInt(100000),
            shippingFeeVnd: BigInt(30000),
            totalVnd: BigInt(130000),
            deliveryAddressSnapshot: sampleStockQuote.deliveryAddress,
            paymentExpiresAt: null,
            confirmationExpiresAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            vendorOrders: [],
            statusHistory: [],
          }),
        },
        vendorOrder: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        orderStatusHistory: {
          create: vi.fn().mockResolvedValue({ id: 'osh-1' }),
        },
      };
      return cb(tx);
    });

    // Mock getOrderDetails returned
    prisma.parentOrder.findUnique.mockResolvedValue({
      id: 'po-1',
      orderNumber: 'PO-20261106-0001',
      buyerId: 'b-1',
      status: ParentOrderStatus.CANCELLED,
      paymentStatus: PaymentStatus.PENDING,
      checkoutType: CheckoutType.IN_STOCK,
      merchandiseSubtotalVnd: BigInt(100000),
      shippingFeeVnd: BigInt(30000),
      totalVnd: BigInt(130000),
      deliveryAddressSnapshot: sampleStockQuote.deliveryAddress,
      paymentExpiresAt: null,
      confirmationExpiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      vendorOrders: [],
      statusHistory: [],
    });

    const result = await service.cancelOrderByBuyer('b-1', 'po-1', { reason: 'Thay đổi nhu cầu' });
    expect(result.status).toBe(ParentOrderStatus.CANCELLED);
    expect(reservationService.releaseReservationsForOrder).toHaveBeenCalledWith(expect.anything(), 'po-1');
  });

  it('người mua không được hủy đơn nếu đơn đã thanh toán thành công', async () => {
    const { service, prisma } = makeService();

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            buyerId: 'b-1',
            status: ParentOrderStatus.PAID,
            paymentStatus: PaymentStatus.SUCCEEDED,
          }),
        },
      };
      return cb(tx);
    });

    await expect(
      service.cancelOrderByBuyer('b-1', 'po-1', { reason: 'Hủy sau khi trả tiền' }),
    ).rejects.toThrow('người mua không thể hủy trực tiếp');
  });

  it('keeps the order open when the verified PayOS attempt changes before the order lock', async () => {
    const { service, prisma } = makeService();
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      parentOrder: {
        findUnique: vi.fn().mockResolvedValue({ buyerId: 'b-1', status: ParentOrderStatus.PENDING_PAYMENT, paymentStatus: PaymentStatus.PENDING }),
        update: vi.fn(),
      },
      paymentAttempt: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    prisma.$transaction.mockImplementation((run: (db: typeof tx) => unknown) => run(tx));
    await expect(service.cancelOrderByBuyer('b-1', 'po-1', undefined, {
      attemptId: 'superseded', reference: '123', amountVnd: 2_000n,
    })).rejects.toMatchObject({ code: 'INVALID_PAYMENT_TRANSITION' });
    expect(tx.parentOrder.update).not.toHaveBeenCalled();
  });
});
