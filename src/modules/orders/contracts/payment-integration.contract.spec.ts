import { describe, expect, it, vi } from 'vitest';
import { ParentOrderStatus, PaymentStatus } from '../../../generated/prisma/enums.js';
import { PaymentIntegrationContractService } from './payment-integration.contract.js';

describe('PaymentIntegrationContractService', () => {
  const makeService = () => {
    const prisma: any = {
      parentOrder: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      orderStatusHistory: {
        create: vi.fn(),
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

    const service = new PaymentIntegrationContractService(prisma);
    return { service, prisma };
  };

  it('lấy thông tin đơn hàng thanh toán thành công (getPayableOrder)', async () => {
    const { service, prisma } = makeService();

    prisma.parentOrder.findUnique.mockResolvedValue({
      id: 'po-1',
      orderNumber: 'PO-20261106-0001',
      buyerId: 'buyer-1',
      totalVnd: BigInt(250000),
      status: ParentOrderStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      paymentExpiresAt: new Date(Date.now() + 600000), // Còn hạn 10 phút
    });

    const info = await service.getPayableOrder('po-1');
    expect(info.id).toBe('po-1');
    expect(info.totalVnd).toBe(250000);
    expect(info.isPayable).toBe(true);
  });

  it('ném lỗi khi không tìm thấy đơn hàng cần thanh toán', async () => {
    const { service, prisma } = makeService();
    prisma.parentOrder.findUnique.mockResolvedValue(null);

    await expect(service.getPayableOrder('po-invalid')).rejects.toThrow('Không tìm thấy đơn hàng cần thanh toán');
  });

  it('xử lý thanh toán thành công chuyển đơn sang PAID và các VendorOrder sang PAID', async () => {
    const { service, prisma } = makeService();

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            orderNumber: 'PO-20261106-0001',
            status: ParentOrderStatus.PENDING_PAYMENT,
            paymentStatus: PaymentStatus.PENDING,
            totalVnd: BigInt(250000),
            paymentExpiresAt: new Date(Date.now() + 600000),
          }),
          update: vi.fn().mockResolvedValue({ id: 'po-1' }),
        },
        vendorOrder: {
          updateMany: vi.fn().mockResolvedValue({ count: 2 }),
        },
        orderStatusHistory: {
          create: vi.fn().mockResolvedValue({ id: 'osh-1' }),
        },
      };
      return cb(tx);
    });

    const result = await service.applyPaymentSucceeded('po-1', 'VNPAY-123456', 250000);
    expect(result.success).toBe(true);
    expect(result.status).toBe(ParentOrderStatus.PAID);
    expect(result.paymentStatus).toBe(PaymentStatus.SUCCEEDED);
  });

  it('tính chất Idempotent: nếu đơn đã PAID thành công trước đó thì trả về kết quả thành công ngay', async () => {
    const { service, prisma } = makeService();

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            orderNumber: 'PO-20261106-0001',
            status: ParentOrderStatus.PAID,
            paymentStatus: PaymentStatus.SUCCEEDED,
            totalVnd: BigInt(250000),
            paymentExpiresAt: null,
          }),
        },
      };
      return cb(tx);
    });

    const result = await service.applyPaymentSucceeded('po-1', 'VNPAY-123456', 250000);
    expect(result.success).toBe(true);
    expect(result.status).toBe(ParentOrderStatus.PAID);
  });

  it('từ chối thanh toán khi số tiền không khớp (PAYMENT_AMOUNT_MISMATCH)', async () => {
    const { service, prisma } = makeService();

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            orderNumber: 'PO-20261106-0001',
            status: ParentOrderStatus.PENDING_PAYMENT,
            paymentStatus: PaymentStatus.PENDING,
            totalVnd: BigInt(250000),
            paymentExpiresAt: new Date(Date.now() + 600000),
          }),
        },
      };
      return cb(tx);
    });

    await expect(service.applyPaymentSucceeded('po-1', 'VNPAY-123456', 200000)).rejects.toThrow(
      'Số tiền thanh toán (200000 VND) không khớp với tổng tiền đơn hàng (250000 VND)',
    );
  });

  it('từ chối thanh toán khi đơn hàng đã quá hạn thanh toán (PAYMENT_EXPIRED)', async () => {
    const { service, prisma } = makeService();

    prisma.$transaction.mockImplementation(async (cb: any) => {
      const tx: any = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        parentOrder: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'po-1',
            orderNumber: 'PO-20261106-0001',
            status: ParentOrderStatus.PENDING_PAYMENT,
            paymentStatus: PaymentStatus.PENDING,
            totalVnd: BigInt(250000),
            paymentExpiresAt: new Date(Date.now() - 60000), // Đã hết hạn 1 phút trước
          }),
        },
      };
      return cb(tx);
    });

    await expect(service.applyPaymentSucceeded('po-1', 'VNPAY-123456', 250000)).rejects.toThrow(
      'Giao dịch thanh toán thất bại do đơn hàng đã quá hạn thanh toán',
    );
  });

  describe('applyPaymentSuccessInTransaction', () => {
    const makeTx = (order: Record<string, unknown>, itemsWithoutReservation = 0) => ({
      $queryRaw: vi.fn().mockResolvedValue([]),
      parentOrder: { findUnique: vi.fn().mockResolvedValue(order), update: vi.fn() },
      vendorOrder: { updateMany: vi.fn() },
      orderItem: { count: vi.fn().mockResolvedValue(itemsWithoutReservation) },
      orderStatusHistory: { create: vi.fn() },
    });
    const payableOrder = {
      id: 'po-1',
      orderNumber: 'PO-1',
      status: ParentOrderStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      totalVnd: BigInt(250000),
      paymentExpiresAt: new Date(Date.now() + 600000),
      checkoutType: 'IN_STOCK',
    };

    it('khóa đơn hàng trước khi đọc trạng thái', async () => {
      const { service } = makeService();
      const tx: any = makeTx(payableOrder);
      await service.applyPaymentSuccessInTransaction(tx, 'po-1', 'REF', 250000);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.parentOrder.findUnique.mock.invocationCallOrder[0]);
    });

    it('tiền về sau hạn: trả NOT_PAYABLE có cấu trúc, không đổi trạng thái đơn', async () => {
      const { service } = makeService();
      const tx: any = makeTx({ ...payableOrder, paymentExpiresAt: new Date(Date.now() - 1000) });
      const result = await service.applyPaymentSuccessInTransaction(tx, 'po-1', 'REF', 250000);
      expect(result).toMatchObject({ outcome: 'NOT_PAYABLE', reason: 'DEADLINE_PASSED' });
      expect(tx.parentOrder.update).not.toHaveBeenCalled();
    });

    it('đơn đã hủy: không hồi sinh đơn', async () => {
      const { service } = makeService();
      const tx: any = makeTx({ ...payableOrder, status: ParentOrderStatus.CANCELLED, paymentExpiresAt: null });
      const result = await service.applyPaymentSuccessInTransaction(tx, 'po-1', 'REF', 250000);
      expect(result).toMatchObject({ outcome: 'NOT_PAYABLE', reason: 'ORDER_NOT_PAYABLE' });
      expect(tx.parentOrder.update).not.toHaveBeenCalled();
    });

    it('đơn IN_STOCK mất giữ tồn kho: không chuyển sang PAID', async () => {
      const { service } = makeService();
      const tx: any = makeTx(payableOrder, 1);
      const result = await service.applyPaymentSuccessInTransaction(tx, 'po-1', 'REF', 250000);
      expect(result).toMatchObject({ outcome: 'NOT_PAYABLE', reason: 'RESERVATION_INVALID' });
      expect(tx.parentOrder.update).not.toHaveBeenCalled();
    });

    it('sai số tiền: trả AMOUNT_MISMATCH', async () => {
      const { service } = makeService();
      const tx: any = makeTx(payableOrder);
      const result = await service.applyPaymentSuccessInTransaction(tx, 'po-1', 'REF', 1);
      expect(result).toMatchObject({ outcome: 'AMOUNT_MISMATCH', expectedAmountVnd: 250000 });
    });
  });
});
