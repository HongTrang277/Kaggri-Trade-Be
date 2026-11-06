import { describe, expect, it, vi } from 'vitest';
import { ParentOrderStatus } from '../../../generated/prisma/enums.js';
import { OrderExpiryService } from './order-expiry.service.js';

describe('OrderExpiryService', () => {
  const makeService = () => {
    const prisma: any = {
      parentOrder: {
        findMany: vi.fn(),
      },
      $transaction: vi.fn().mockImplementation(async (cb) => {
        const tx: any = {
          parentOrder: {
            findUnique: vi.fn(),
            update: vi.fn(),
          },
          vendorOrder: {
            updateMany: vi.fn(),
          },
          orderStatusHistory: {
            create: vi.fn(),
          },
        };
        return cb(tx);
      }),
    };

    const reservationService: any = {
      releaseReservationsForOrder: vi.fn().mockResolvedValue(2),
    };

    const service = new OrderExpiryService(prisma, reservationService);
    return { service, prisma, reservationService };
  };

  it('xử lý hết hạn thanh toán: chuyển trạng thái sang PAYMENT_EXPIRED và giải phóng tồn kho', async () => {
    const { service, prisma, reservationService } = makeService();

    prisma.parentOrder.findMany.mockResolvedValue([
      { id: 'po-1', orderNumber: 'PO-20261106-0001' },
    ]);

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            status: ParentOrderStatus.PENDING_PAYMENT,
          }),
          update: vi.fn().mockResolvedValue({ id: 'po-1' }),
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

    const count = await service.processExpiredPaymentOrders();
    expect(count).toBe(1);
    expect(reservationService.releaseReservationsForOrder).toHaveBeenCalled();
  });

  it('xử lý hết hạn xác nhận Preorder: chuyển trạng thái sang EXPIRED_CONFIRMATION', async () => {
    const { service, prisma } = makeService();

    prisma.parentOrder.findMany.mockResolvedValue([
      { id: 'po-pre-1', orderNumber: 'PO-20261106-0002' },
    ]);

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-pre-1',
            status: ParentOrderStatus.AWAITING_VENDOR_CONFIRMATION,
          }),
          update: vi.fn().mockResolvedValue({ id: 'po-pre-1' }),
        },
        vendorOrder: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        orderStatusHistory: {
          create: vi.fn().mockResolvedValue({ id: 'osh-2' }),
        },
      };
      return cb(tx);
    });

    const count = await service.processExpiredPreorders();
    expect(count).toBe(1);
  });
});
