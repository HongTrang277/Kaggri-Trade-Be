import { describe, expect, it } from 'vitest';
import { SaleUnit } from '../../../generated/prisma/enums.js';
import { DemoShippingQuoteProvider, shippingWeightKg, type ShippingQuoteItem } from './shipping-quote.provider.js';

const item = (unit: SaleUnit, quantity: number, packWeightKg?: number | null): ShippingQuoteItem =>
  ({ productId: 'p-1', unit, quantity, packWeightKg, originProvince: 'Lâm Đồng' });

describe('shippingWeightKg', () => {
  it('hàng bán theo kg lấy đúng số lượng, bỏ qua khối lượng gói', () => {
    expect(shippingWeightKg([item(SaleUnit.KG, 12.5, 10)])).toBe(12.5);
  });

  it('dùng khối lượng nhà cung cấp khai báo, thiếu thì dùng mức mặc định', () => {
    expect(shippingWeightKg([item(SaleUnit.BOX, 4, 2.5)])).toBe(10);
    expect(shippingWeightKg([item(SaleUnit.BOX, 4)])).toBe(20);
    expect(shippingWeightKg([item(SaleUnit.BUNCH, 10, null), item(SaleUnit.KG, 5)])).toBe(15);
  });
});

describe('DemoShippingQuoteProvider', () => {
  const provider = new DemoShippingQuoteProvider({ get: (key: string) => (key === 'DEMO_SHIPPING_MODE' ? 'REGIONAL' : undefined) } as any);
  const fee = (province: string, items: ShippingQuoteItem[]) =>
    provider.calculateShippingFee({ vendorId: 'v-1', items, deliveryAddress: { province, ward: 'Phường 1', addressLine: '1 Trần Phú' } });

  it('tính phụ phí theo khối lượng cho cả hàng không bán theo kg', async () => {
    expect(await fee('Tỉnh Lâm Đồng', [item(SaleUnit.KG, 20)])).toBe(20_000);
    expect(await fee('Đà Nẵng', [item(SaleUnit.KG, 500)])).toBe(520_000);
    expect(await fee('Đà Nẵng', [item(SaleUnit.PIECE, 100)])).toBe(120_000);
  });
});
