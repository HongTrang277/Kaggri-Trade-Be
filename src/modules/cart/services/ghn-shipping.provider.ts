import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { findGhnArea, type GhnArea } from './ghn-areas.js';
import {
  DemoShippingQuoteProvider,
  shippingWeightKg,
  type ShippingQuoteItem,
  type ShippingQuoteProvider,
  type ShippingQuoteRequest,
} from './shipping-quote.provider.js';

const GHN_FEE_URL = 'https://online-gateway.ghn.vn/shiip/public-api/v2/shipping-order/fee';
const GHN_TIMEOUT_MS = 5_000;
/** GHN chỉ nhận đơn tối đa 50 kg. Phần vượt quá tính theo đơn giá của sàn, không phải giá của GHN. */
const GHN_MAX_WEIGHT_KG = 50;
const EXTRA_KG_FEE_VND = 1_000;
/** GHN tách dịch vụ hàng nhẹ và hàng nặng ở mốc 20 kg. */
const HEAVY_FROM_KG = 20;
/** Kích thước kiện nhỏ để GHN tính phí theo khối lượng thật, vì sản phẩm chưa khai báo kích thước. */
const PARCEL_CM = { length: 20, width: 20, height: 10 };

/** Phí vận chuyển theo bảng giá GHN; dùng công thức dự phòng khi chưa có khóa hoặc GHN không trả lời. */
@Injectable()
export class GhnShippingQuoteProvider implements ShippingQuoteProvider {
  private readonly logger = new Logger(GhnShippingQuoteProvider.name);
  private readonly token: string | undefined;
  private readonly shopId: string | undefined;

  constructor(
    config: ConfigService,
    private readonly fallback: DemoShippingQuoteProvider,
  ) {
    this.token = config.get<string>('GHN_LIVE_TOKEN')?.trim();
    this.shopId = config.get<string>('GHN_LIVE_SHOP_ID')?.trim();
  }

  async calculateShippingFee(request: ShippingQuoteRequest): Promise<number> {
    if (!this.token || !this.shopId) return this.fallback.calculateShippingFee(request);
    try {
      const destination = findGhnArea(request.deliveryAddress);
      if (!destination) throw new Error(`Unknown delivery province "${request.deliveryAddress.province}"`);

      // Mỗi nơi gửi là một chuyến hàng riêng.
      const shipments = new Map<number, { origin: GhnArea; items: ShippingQuoteItem[] }>();
      for (const item of request.items) {
        const origin = findGhnArea({ province: item.originProvince ?? '', district: item.originDistrict });
        if (!origin) throw new Error(`Unknown origin province "${item.originProvince ?? ''}"`);
        const shipment = shipments.get(origin.wardId) ?? { origin, items: [] };
        shipment.items.push(item);
        shipments.set(origin.wardId, shipment);
      }
      const fees = await Promise.all(
        [...shipments.values()].map(({ origin, items }) => this.shipmentFee(origin, destination, shippingWeightKg(items))),
      );
      return fees.reduce((total, fee) => total + fee, 0);
    } catch (error) {
      this.logger.warn(`GHN fee unavailable, using the fallback rates: ${error instanceof Error ? error.message : 'unknown error'}`);
      return this.fallback.calculateShippingFee(request);
    }
  }

  private async shipmentFee(origin: GhnArea, destination: GhnArea, kilograms: number): Promise<number> {
    const ghnFee = await this.requestFee(origin, destination, Math.min(kilograms, GHN_MAX_WEIGHT_KG));
    return ghnFee + Math.ceil(Math.max(0, kilograms - GHN_MAX_WEIGHT_KG)) * EXTRA_KG_FEE_VND;
  }

  /** Chỉ gửi phường/xã và tỉnh; tên, số điện thoại và số nhà của người mua không rời khỏi hệ thống. */
  private async requestFee(origin: GhnArea, destination: GhnArea, kilograms: number): Promise<number> {
    const heavy = kilograms >= HEAVY_FROM_KG;
    const parcel = { weight: Math.max(1, Math.ceil(kilograms * 1_000)), ...PARCEL_CM };
    const response = await fetch(GHN_FEE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Token: this.token!, ShopId: this.shopId! },
      body: JSON.stringify({
        service_type_id: heavy ? 5 : 2,
        is_new_from_address: true,
        from_ward_id_v2: origin.wardId,
        from_address_v2: `${origin.ward}, ${origin.province}`,
        is_new_to_address: true,
        to_ward_id_v2: destination.wardId,
        to_address_v2: `${destination.ward}, ${destination.province}`,
        ...parcel,
        ...(heavy ? { items: [{ name: 'Nông sản', quantity: 1, ...parcel }] } : {}),
      }),
      signal: AbortSignal.timeout(GHN_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GHN responded with HTTP ${response.status}`);
    const total = ((await response.json()) as { data?: { total?: unknown } }).data?.total;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0) throw new Error('GHN returned no fee');
    return total;
  }
}
