import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { ReservationStatus } from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';

@Injectable()
export class InventoryReservationService {
  /**
   * Giữ tồn kho nguyên tử cho đơn hàng IN_STOCK:
   * 1. Cập nhật có điều kiện trên bảng product_inventories: reservedQuantity += qty nếu onHand - reserved >= qty.
   * 2. Tạo bản ghi InventoryReservation với status ACTIVE.
   */
  async reserveStock(
    tx: PrismaTransactionClient,
    orderItemId: string,
    productId: string,
    quantity: number | Prisma.Decimal,
    expiresAt?: Date,
  ) {
    const qtyDecimal = new Prisma.Decimal(quantity);
    const qtyNumber = qtyDecimal.toNumber();

    // Thực hiện cập nhật nguyên tử có điều kiện bằng raw SQL để chống oversell tuyệt đối
    const updateCount = await tx.$executeRaw`
      UPDATE "product_inventories"
      SET "reservedQuantity" = "reservedQuantity" + ${qtyNumber}::numeric,
          "version" = "version" + 1,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "productId" = ${productId}::uuid
        AND ("onHandQuantity" - "reservedQuantity") >= ${qtyNumber}::numeric
    `;

    if (updateCount === 0) {
      throw new AppException(
        ErrorCode.INSUFFICIENT_STOCK,
        `Tồn kho sản phẩm không đủ để giữ hàng (yêu cầu ${qtyNumber})`,
        HttpStatus.CONFLICT,
      );
    }

    const reservation = await tx.inventoryReservation.create({
      data: {
        orderItemId,
        productId,
        quantity: qtyDecimal,
        status: ReservationStatus.ACTIVE,
        expiresAt: expiresAt ?? null,
      },
    });

    return reservation;
  }

  /**
   * Giải phóng một khoản giữ tồn kho (khi hủy đơn hoặc hết hạn thanh toán):
   * Giảm reservedQuantity đúng 1 lần duy nhất và đánh dấu RELEASED.
   */
  async releaseReservation(tx: PrismaTransactionClient, reservationId: string): Promise<boolean> {
    const res = await tx.inventoryReservation.findUnique({
      where: { id: reservationId },
    });

    if (!res || res.status !== ReservationStatus.ACTIVE) {
      return false; // Đã được giải phóng trước đó hoặc không tồn tại (idempotent)
    }

    const qtyNumber = Number(res.quantity);

    // Cập nhật trạng thái reservation sang RELEASED trước
    await tx.inventoryReservation.update({
      where: { id: reservationId },
      data: {
        status: ReservationStatus.RELEASED,
        releasedAt: new Date(),
      },
    });

    // Giảm reservedQuantity, đảm bảo reservedQuantity >= 0
    await tx.$executeRaw`
      UPDATE "product_inventories"
      SET "reservedQuantity" = GREATEST(0, "reservedQuantity" - ${qtyNumber}::numeric),
          "version" = "version" + 1,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "productId" = ${res.productId}::uuid
    `;

    return true;
  }

  /**
   * Giải phóng toàn bộ các khoản giữ tồn kho của một ParentOrder.
   */
  async releaseReservationsForOrder(tx: PrismaTransactionClient, parentOrderId: string): Promise<number> {
    const reservations = await tx.inventoryReservation.findMany({
      where: {
        orderItem: {
          vendorOrder: { parentOrderId },
        },
        status: ReservationStatus.ACTIVE,
      },
    });

    let releasedCount = 0;
    for (const r of reservations) {
      const ok = await this.releaseReservation(tx, r.id);
      if (ok) releasedCount++;
    }

    return releasedCount;
  }

  /**
   * Phân bổ hàng thực tế cho đơn hàng PREORDER đã thanh toán:
   * Khi hàng đã về kho thật, kiểm tra tồn kho khả dụng hiện hành và tạo reservation.
   */
  async allocatePreorderStock(
    tx: PrismaTransactionClient,
    orderItemId: string,
    productId: string,
    quantity: number | Prisma.Decimal,
  ) {
    return this.reserveStock(tx, orderItemId, productId, quantity);
  }

  /**
   * Tiêu thụ các khoản giữ tồn kho khi Buyer nghiệm thu hàng (ACTIVE -> CONSUMED),
   * trừ onHandQuantity và reservedQuantity tương ứng.
   */
  async consumeReservationsForVendorOrder(tx: PrismaTransactionClient, vendorOrderId: string): Promise<number> {
    const reservations = await tx.inventoryReservation.findMany({
      where: {
        orderItem: { vendorOrderId },
        status: ReservationStatus.ACTIVE,
      },
    });

    const now = new Date();
    let count = 0;
    for (const r of reservations) {
      const qtyNumber = Number(r.quantity);
      await tx.inventoryReservation.update({
        where: { id: r.id },
        data: { status: ReservationStatus.CONSUMED, consumedAt: now },
      });
      await tx.$executeRaw`
        UPDATE "product_inventories"
        SET "onHandQuantity" = GREATEST(0, "onHandQuantity" - ${qtyNumber}::numeric),
            "reservedQuantity" = GREATEST(0, "reservedQuantity" - ${qtyNumber}::numeric),
            "version" = "version" + 1,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "productId" = ${r.productId}::uuid
      `;
      count++;
    }
    return count;
  }
}
