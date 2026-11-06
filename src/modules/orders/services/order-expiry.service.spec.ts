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
          $queryRaw: vi.fn().mockResolvedValue([]),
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
        $queryRaw: vi.fn().mockResolvedValue([]),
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
        $queryRaw: vi.fn().mockResolvedValue([]),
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

  describe('không ghi đè đơn đã kết thúc', () => {
    const run = async (locked: Record<string, unknown>) => {
      const { service, prisma, reservationService } = makeService();
      prisma.parentOrder.findMany.mockResolvedValue([{ id: 'po-1', orderNumber: 'PO-1' }]);
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: { findUnique: vi.fn().mockResolvedValue(locked), update: vi.fn() },
        vendorOrder: { updateMany: vi.fn() },
        orderStatusHistory: { create: vi.fn() },
      };
      prisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
      const count = await service.processExpiredPaymentOrders();
      return { count, tx, reservationService };
    };

    it('đơn đã bị hủy trong lúc quét không bị đổi thành PAYMENT_EXPIRED', async () => {
      const { count, tx, reservationService } = await run({ status: ParentOrderStatus.CANCELLED, paymentStatus: 'PENDING', paymentExpiresAt: new Date(0) });
      expect(count).toBe(0);
      expect(tx.parentOrder.update).not.toHaveBeenCalled();
      expect(reservationService.releaseReservationsForOrder).not.toHaveBeenCalled();
    });

    it('đơn đã thanh toán trong lúc quét không bị hết hạn', async () => {
      const { count, tx } = await run({ status: ParentOrderStatus.PAID, paymentStatus: 'SUCCEEDED', paymentExpiresAt: new Date(0) });
      expect(count).toBe(0);
      expect(tx.parentOrder.update).not.toHaveBeenCalled();
    });

    it('giữ nghĩa vụ hoàn tiền nếu tiền đã về trước khi đơn được quét hết hạn', async () => {
      const { count, tx } = await run({ status: ParentOrderStatus.PENDING_PAYMENT, paymentStatus: 'REFUND_REQUIRED', paymentExpiresAt: new Date(0) });
      expect(count).toBe(1);
      expect(tx.parentOrder.update.mock.calls[0][0].data).toMatchObject({ status: ParentOrderStatus.PAYMENT_EXPIRED, paymentStatus: 'REFUND_REQUIRED' });
    });
  });
});
