import { describe, expect, it, vi } from 'vitest';
import {
  ParentOrderStatus,
  PaymentStatus,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import { VendorOrdersService } from './vendor-orders.service.js';

describe('VendorOrdersService', () => {
  const makeService = () => {
    const prisma: any = {
      vendorProfile: {
        findUnique: vi.fn(),
      },
      vendorOrder: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
      },
      $transaction: vi.fn().mockImplementation(async (cb) => {
        const tx: any = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          vendorOrder: {
            findUnique: vi.fn(),
            findMany: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
            findUniqueOrThrow: vi.fn(),
          },
          parentOrder: {
            findUnique: vi.fn(),
            update: vi.fn(),
          },
          orderStatusHistory: {
            create: vi.fn(),
          },
        };
        return cb(tx);
      }),
    };

    const reservationService: any = {
      allocatePreorderStock: vi.fn().mockResolvedValue({ id: 'res-alloc-1' }),
    };

    const service = new VendorOrdersService(prisma, reservationService);
    return { service, prisma, reservationService };
  };

  const sampleVendor = {
    id: 'v-1',
    userId: 'u-vendor-1',
    displayName: 'Nông trại Đà Lạt',
  };

  it('xác nhận Preorder: trường hợp vẫn còn vendor khác chưa xác nhận -> ParentOrder giữ nguyên AWAITING_VENDOR_CONFIRMATION', async () => {
    const { service, prisma } = makeService();

    prisma.vendorProfile.findUnique.mockResolvedValue(sampleVendor);

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        vendorOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'vo-1',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.AWAITING_CONFIRMATION,
            parentOrder: {
              id: 'po-pre-1',
              status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
              confirmationExpiresAt: new Date(Date.now() + 3600000),
            },
          }),
          findMany: vi.fn().mockResolvedValue([
            { status: VendorOrderStatus.CONFIRMED },
            { status: VendorOrderStatus.AWAITING_CONFIRMATION }, // Vẫn còn vendor khác chưa xác nhận
          ]),
          update: vi.fn().mockResolvedValue({
            id: 'vo-1',
            orderNumber: 'VO-PRE-01',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.CONFIRMED,
            merchandiseSubtotalVnd: BigInt(50000),
            shippingFeeVnd: BigInt(20000),
            totalVnd: BigInt(70000),
            vendor: { id: 'v-1', displayName: 'Nông trại Đà Lạt' },
            items: [],
          }),
        },
        parentOrder: {
          update: vi.fn(),
        },
        orderStatusHistory: {
          create: vi.fn(),
        },
      };
      return cb(tx);
    });

    const res = await service.confirmPreorder('u-vendor-1', 'vo-1', {
      estimatedReadyAt: new Date(Date.now() + 86400000).toISOString(),
    });

    expect(res.status).toBe(VendorOrderStatus.CONFIRMED);
  });

  it('xác nhận Preorder (All-or-Nothing): khi TẤT CẢ các vendor đều đã xác nhận -> ParentOrder chuyển sang READY_FOR_PAYMENT', async () => {
    const { service, prisma } = makeService();

    prisma.vendorProfile.findUnique.mockResolvedValue(sampleVendor);

    let parentOrderUpdatedToReady = false;

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        vendorOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'vo-2',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.AWAITING_CONFIRMATION,
            parentOrder: {
              id: 'po-pre-1',
              status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
              confirmationExpiresAt: new Date(Date.now() + 3600000),
            },
          }),
          findMany: vi.fn().mockResolvedValue([
            { status: VendorOrderStatus.CONFIRMED },
            { status: VendorOrderStatus.CONFIRMED }, // Tất cả đã xác nhận
          ]),
          update: vi.fn().mockResolvedValue({
            id: 'vo-2',
            orderNumber: 'VO-PRE-02',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.CONFIRMED,
            merchandiseSubtotalVnd: BigInt(50000),
            shippingFeeVnd: BigInt(20000),
            totalVnd: BigInt(70000),
            vendor: { id: 'v-1', displayName: 'Nông trại Đà Lạt' },
            items: [],
          }),
        },
        parentOrder: {
          update: vi.fn().mockImplementation(({ data }) => {
            if (data.status === ParentOrderStatus.READY_FOR_PAYMENT) {
              parentOrderUpdatedToReady = true;
            }
            return Promise.resolve({ id: 'po-pre-1' });
          }),
        },
        orderStatusHistory: {
          create: vi.fn(),
        },
      };
      return cb(tx);
    });

    const res = await service.confirmPreorder('u-vendor-1', 'vo-2', {
      estimatedReadyAt: new Date(Date.now() + 86400000).toISOString(),
    });

    expect(res.status).toBe(VendorOrderStatus.CONFIRMED);
    expect(parentOrderUpdatedToReady).toBe(true);
  });

  it('từ chối Preorder (All-or-Nothing): khi một Vendor từ chối, toàn bộ đơn chuyển VENDOR_REJECTED và các VendorOrder khác bị CANCELLED', async () => {
    const { service, prisma } = makeService();

    prisma.vendorProfile.findUnique.mockResolvedValue(sampleVendor);

    let parentRejected = false;
    let siblingsCancelled = false;

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        vendorOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'vo-1',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.AWAITING_CONFIRMATION,
            parentOrder: {
              id: 'po-pre-1',
              status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
              confirmationExpiresAt: new Date(Date.now() + 3600000),
            },
          }),
          update: vi.fn().mockResolvedValue({
            id: 'vo-1',
            orderNumber: 'VO-PRE-01',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.CANCELLED,
            merchandiseSubtotalVnd: BigInt(50000),
            shippingFeeVnd: BigInt(20000),
            totalVnd: BigInt(70000),
            vendor: { id: 'v-1', displayName: 'Nông trại Đà Lạt' },
            items: [],
          }),
          updateMany: vi.fn().mockImplementation(() => {
            siblingsCancelled = true;
            return Promise.resolve({ count: 1 });
          }),
          findUniqueOrThrow: vi.fn().mockResolvedValue({
            id: 'vo-1',
            orderNumber: 'VO-PRE-01',
            vendorId: 'v-1',
            parentOrderId: 'po-pre-1',
            status: VendorOrderStatus.CANCELLED,
            merchandiseSubtotalVnd: BigInt(50000),
            shippingFeeVnd: BigInt(20000),
            totalVnd: BigInt(70000),
            vendor: { id: 'v-1', displayName: 'Nông trại Đà Lạt' },
            items: [],
          }),
        },
        parentOrder: {
          update: vi.fn().mockImplementation(({ data }) => {
            if (data.status === ParentOrderStatus.CANCELLED) {
              parentRejected = true;
            }
            return Promise.resolve({ id: 'po-pre-1' });
          }),
        },
        orderStatusHistory: {
          create: vi.fn(),
        },
      };
      return cb(tx);
    });

    const res = await service.rejectPreorder('u-vendor-1', 'vo-1', {
      reason: 'Vùng trồng gặp mưa bão, không thể giao đủ sản lượng',
    });

    expect(res.status).toBe(VendorOrderStatus.CANCELLED);
    expect(parentRejected).toBe(true);
    expect(siblingsCancelled).toBe(true);
  });

  it('chuẩn bị hàng (prepareOrder): chỉ được phép khi đơn đã PAID (100% Prepayment)', async () => {
    const { service, prisma } = makeService();

    prisma.vendorProfile.findUnique.mockResolvedValue(sampleVendor);

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        vendorOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'vo-1',
            vendorId: 'v-1',
            status: VendorOrderStatus.PENDING_PAYMENT, // Chưa thanh toán
            parentOrder: {
              paymentStatus: PaymentStatus.PENDING,
            },
          }),
        },
      };
      return cb(tx);
    });

    await expect(service.prepareOrder('u-vendor-1', 'vo-1')).rejects.toThrow(
      'Chỉ được bắt đầu chuẩn bị hàng khi đơn hàng đã được thanh toán (PAID)',
    );
  });
});
