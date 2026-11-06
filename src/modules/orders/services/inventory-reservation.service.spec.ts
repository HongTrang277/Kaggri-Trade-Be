import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../../generated/prisma/client.js';
import { ReservationStatus } from '../../../generated/prisma/enums.js';
import { InventoryReservationService } from './inventory-reservation.service.js';

describe('InventoryReservationService', () => {
  const service = new InventoryReservationService();

  it('giữ kho thành công khi tồn kho khả dụng đáp ứng', async () => {
    const tx: any = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      inventoryReservation: {
        create: vi.fn().mockResolvedValue({
          id: 'res-1',
          orderItemId: 'oi-1',
          productId: 'prod-1',
          quantity: new Prisma.Decimal(5),
          status: ReservationStatus.ACTIVE,
          expiresAt: null,
        }),
      },
    };

    const res = await service.reserveStock(tx, 'oi-1', 'prod-1', 5);
    expect(res.id).toBe('res-1');
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(tx.inventoryReservation.create).toHaveBeenCalledWith({
      data: {
        orderItemId: 'oi-1',
        productId: 'prod-1',
        quantity: new Prisma.Decimal(5),
        status: ReservationStatus.ACTIVE,
        expiresAt: null,
      },
    });
  });

  it('ném lỗi INSUFFICIENT_STOCK khi tồn kho khả dụng không đủ', async () => {
    const tx: any = {
      $executeRaw: vi.fn().mockResolvedValue(0), // Không có dòng nào được cập nhật
      inventoryReservation: {
        create: vi.fn(),
      },
    };

    await expect(service.reserveStock(tx, 'oi-1', 'prod-1', 100)).rejects.toThrow(
      'Tồn kho sản phẩm không đủ để giữ hàng',
    );
    expect(tx.inventoryReservation.create).not.toHaveBeenCalled();
  });

  it('giải phóng kho (releaseReservation) giảm reservedQuantity và chuyển trạng thái sang RELEASED', async () => {
    const tx: any = {
      inventoryReservation: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'res-1',
          productId: 'prod-1',
          quantity: new Prisma.Decimal(4),
          status: ReservationStatus.ACTIVE,
        }),
        update: vi.fn().mockResolvedValue({ id: 'res-1', status: ReservationStatus.RELEASED }),
      },
      $executeRaw: vi.fn().mockResolvedValue(1),
    };

    const result = await service.releaseReservation(tx, 'res-1');
    expect(result).toBe(true);
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(tx.inventoryReservation.update).toHaveBeenCalledWith({
      where: { id: 'res-1' },
      data: { status: ReservationStatus.RELEASED, releasedAt: expect.any(Date) },
    });
  });

  it('bỏ qua nếu reservation không ở trạng thái ACTIVE khi release', async () => {
    const tx: any = {
      inventoryReservation: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'res-1',
          status: ReservationStatus.RELEASED,
        }),
        update: vi.fn(),
      },
      $executeRaw: vi.fn(),
    };

    const result = await service.releaseReservation(tx, 'res-1');
    expect(result).toBe(false);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.inventoryReservation.update).not.toHaveBeenCalled();
  });

  it('giải phóng toàn bộ các khoản giữ tồn kho của đơn hàng (releaseReservationsForOrder)', async () => {
    const tx: any = {
      inventoryReservation: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'res-1', productId: 'p-1', quantity: new Prisma.Decimal(2), status: ReservationStatus.ACTIVE },
          { id: 'res-2', productId: 'p-2', quantity: new Prisma.Decimal(3), status: ReservationStatus.ACTIVE },
        ]),
        findUnique: vi.fn().mockImplementation(({ where }) => {
          if (where.id === 'res-1') {
            return Promise.resolve({
              id: 'res-1',
              productId: 'p-1',
              quantity: new Prisma.Decimal(2),
              status: ReservationStatus.ACTIVE,
            });
          }
          return Promise.resolve({
            id: 'res-2',
            productId: 'p-2',
            quantity: new Prisma.Decimal(3),
            status: ReservationStatus.ACTIVE,
          });
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      $executeRaw: vi.fn().mockResolvedValue(1),
    };

    const count = await service.releaseReservationsForOrder(tx, 'parent-order-1');
    expect(count).toBe(2);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });
});
