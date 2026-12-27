import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaleUnit } from '../../../generated/prisma/enums.js';
import { DELIVERY_AREAS, findGhnArea } from './ghn-areas.js';
import { GhnShippingQuoteProvider } from './ghn-shipping.provider.js';
import type { ShippingQuoteItem } from './shipping-quote.provider.js';

const item = (quantity: number, originProvince: string | null = 'Hà Nội'): ShippingQuoteItem => ({
  productId: 'p-1',
  unit: SaleUnit.KG,
  quantity,
  originProvince,
});

function setup(ghn: () => Promise<Response> = async () => Response.json({ data: { total: 100_000 } }), keys = true) {
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => ghn());
  vi.stubGlobal('fetch', fetchMock);
  const config: any = { get: (key: string) => (keys && key.startsWith('GHN_LIVE_') ? `${key}-value` : undefined) };
  const fallback: any = { calculateShippingFee: vi.fn().mockResolvedValue(40_000) };
  const provider = new GhnShippingQuoteProvider(config, fallback);
  vi.spyOn((provider as any).logger, 'warn').mockImplementation(() => undefined);
  const fee = (items: ShippingQuoteItem[], province = 'Đà Nẵng', ward = 'Phường Hải Châu') =>
    provider.calculateShippingFee({ vendorId: 'v-1', items, deliveryAddress: { province, ward, addressLine: '12 Lê Duẩn' } });
  const body = (call = 0) => JSON.parse(String(fetchMock.mock.calls[call]![1].body));
  return { fee, body, fetchMock, fallback };
}

afterEach(() => vi.unstubAllGlobals());

describe('findGhnArea', () => {
  it('có đủ 34 tỉnh và luôn tìm được phường trung tâm', () => {
    expect(DELIVERY_AREAS).toHaveLength(34);
    for (const { province, wards } of DELIVERY_AREAS) {
      const area = findGhnArea({ province });
      expect(area?.province).toBe(province);
      expect(wards).toContain(area?.ward);
    }
  });

  it('khớp tên phường khi thiếu tiền tố hoặc khác cách bỏ dấu', () => {
    expect(findGhnArea({ province: 'Thành phố Đà Nẵng', ward: 'hải châu' })?.ward).toBe('Phường Hải Châu');
    expect(findGhnArea({ province: 'Hồ Chí Minh', ward: 'P. Sài Gòn' })?.ward).toBe('Phường Sài Gòn');
    expect(findGhnArea({ province: 'Tỉnh Hoà Bình', ward: 'Phường Hoà Bình' })).toMatchObject({ province: 'Phú Thọ', ward: 'Phường Hòa Bình' });
  });

  it('đổi tỉnh cũ sang tỉnh hiện hành, phường cũ lấy theo quận rồi đến phường trung tâm', () => {
    expect(findGhnArea({ province: 'Quảng Nam', ward: 'Phường Hội An' })).toMatchObject({ province: 'Đà Nẵng', ward: 'Phường Hội An' });
    expect(findGhnArea({ province: 'TP. Hồ Chí Minh', district: 'TP. Thủ Đức', ward: 'Phường Linh Trung' })?.ward).toBe('Phường Thủ Đức');
    expect(findGhnArea({ province: 'Bình Dương', ward: 'Phường 1' })).toMatchObject({ province: 'TP. Hồ Chí Minh', ward: 'Phường Thủ Dầu Một' });
    expect(findGhnArea({ province: 'Atlantis', ward: 'Phường 1' })).toBeNull();
  });
});

describe('GhnShippingQuoteProvider', () => {
  it('chọn dịch vụ theo khối lượng và chỉ gửi phường/xã, tỉnh cho GHN', async () => {
    const { fee, body, fetchMock } = setup();
    expect(await fee([item(10)])).toBe(100_000);
    expect(await fee([item(20)])).toBe(100_000);

    expect(body(0)).toMatchObject({ service_type_id: 2, weight: 10_000, to_address_v2: 'Phường Hải Châu, Đà Nẵng' });
    expect(body(0).items).toBeUndefined();
    expect(body(1)).toMatchObject({ service_type_id: 5, weight: 20_000, items: [{ weight: 20_000 }] });
    expect(String(fetchMock.mock.calls[0]![1].body)).not.toContain('Lê Duẩn');
  });

  it.each([
    [50, 100_000],
    [50.2, 101_000],
    [60, 110_000],
    [500, 550_000],
  ])('đơn %s kg: hỏi GHN tối đa 50 kg, phần vượt cộng 1.000 đ/kg', async (kilograms, expected) => {
    const { fee, body } = setup();
    expect(await fee([item(kilograms)])).toBe(expected);
    expect(body().weight).toBe(50_000);
  });

  it('gộp hàng cùng nơi gửi, tách chuyến khi khác nơi gửi', async () => {
    const { fee, body, fetchMock } = setup();
    expect(await fee([item(5), item(7), item(3, 'Lâm Đồng')])).toBe(200_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([body(0).weight, body(1).weight]).toEqual([12_000, 3_000]);
  });

  it('chưa có khóa thì dùng công thức dự phòng, không gọi GHN', async () => {
    const { fee, fetchMock } = setup(undefined, false);
    expect(await fee([item(10)])).toBe(40_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<Response>]>([
    ['báo lỗi', async () => Response.json({ message: 'bad request' }, { status: 400 })],
    ['không trả phí', async () => Response.json({ data: null })],
    ['hết thời gian chờ', async () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
  ])('GHN %s thì dùng công thức dự phòng', async (_name, ghn) => {
    const { fee, fallback } = setup(ghn);
    expect(await fee([item(10)])).toBe(40_000);
    expect(fallback.calculateShippingFee).toHaveBeenCalledOnce();
  });

  it('không rõ tỉnh giao hoặc nơi gửi thì dùng công thức dự phòng', async () => {
    const { fee, fetchMock } = setup();
    expect(await fee([item(10)], 'Atlantis')).toBe(40_000);
    expect(await fee([item(10, null)])).toBe(40_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
