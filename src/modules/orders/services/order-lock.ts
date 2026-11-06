import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';

/**
 * Khóa hàng ParentOrder tới hết transaction. Đây là điểm tuần tự hóa duy nhất giữa thanh toán,
 * hết hạn và hủy đơn: luôn khóa ParentOrder trước các bảng khác để tránh deadlock.
 */
export async function lockParentOrder(tx: PrismaTransactionClient, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "parent_orders" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
}
