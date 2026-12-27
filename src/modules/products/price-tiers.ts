import type { Prisma } from '../../generated/prisma/client.js';

/** Đơn giá áp dụng khi đặt từ `minQuantity` trở lên; dưới bậc đầu tiên dùng đơn giá gốc. */
export interface PriceTier {
  minQuantity: number;
  unitPriceVnd: number;
}

interface TieredPrice {
  unitPriceVnd: number;
  /** Đã kiểm tra khi lưu: số lượng tăng dần, đơn giá giảm dần. */
  priceTiers?: Prisma.JsonValue | undefined;
}

export const priceTiersOf = (revision: TieredPrice): PriceTier[] => (revision.priceTiers ?? []) as unknown as PriceTier[];

/** Đơn giá của một sản phẩm theo số lượng đặt. */
export function unitPriceFor(revision: TieredPrice, quantity: number | Prisma.Decimal): number {
  return priceTiersOf(revision).findLast((tier) => Number(quantity) >= tier.minQuantity)?.unitPriceVnd ?? revision.unitPriceVnd;
}
