import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SaleUnit } from '../../../generated/prisma/enums.js';

export const SHIPPING_QUOTE_PROVIDER = Symbol('SHIPPING_QUOTE_PROVIDER');

export interface ShippingQuoteItem {
  productId: string;
  quantity: number;
  unit: SaleUnit;
  /** Khối lượng một đơn vị bán do nhà cung cấp khai báo; bỏ qua khi bán theo kg. */
  packWeightKg?: number | null | undefined;
  /** Nơi gửi hàng: kho của nhà cung cấp, chưa có kho thì lấy vùng trồng. */
  originProvince?: string | null | undefined;
  originDistrict?: string | null | undefined;
}

export interface ShippingQuoteRequest {
  vendorId: string;
  items: ShippingQuoteItem[];
  deliveryAddress: {
    province: string;
    district?: string | undefined;
    ward: string;
    addressLine: string;
  };
}

export interface ShippingQuoteProvider {
  calculateShippingFee(request: ShippingQuoteRequest): Promise<number>;
}

/** Khối lượng ước tính (kg) của một đơn vị bán, dùng khi nhà cung cấp chưa khai báo khối lượng. */
const DEFAULT_UNIT_WEIGHT_KG: Record<SaleUnit, number> = { KG: 1, BAG: 10, BOX: 5, BUNCH: 1, PIECE: 1 };

/** Tổng khối lượng tính phí của một nhóm hàng, theo kg. */
export function shippingWeightKg(items: Pick<ShippingQuoteItem, 'quantity' | 'unit' | 'packWeightKg'>[]): number {
  return items.reduce((total, { quantity, unit, packWeightKg }) => {
    const unitWeight = unit === SaleUnit.KG ? 1 : packWeightKg || DEFAULT_UNIT_WEIGHT_KG[unit];
    return total + quantity * unitWeight;
  }, 0);
}

@Injectable()
export class DemoShippingQuoteProvider implements ShippingQuoteProvider {
  private readonly defaultFee: number;

  constructor(private readonly config: ConfigService) {
    const raw = config.get<string | number>('DEMO_SHIPPING_FEE_PER_VENDOR_VND');
    this.defaultFee = raw ? Number(raw) : 30000;
  }

  async calculateShippingFee(request: ShippingQuoteRequest): Promise<number> {
    if (this.config.get('DEMO_SHIPPING_MODE') !== 'REGIONAL') return this.defaultFee;
    const normalize = (province: string) => province.trim().toLocaleLowerCase('vi').replace(/^(tỉnh|thành phố|tp\.?)\s+/, '');
    const destination = normalize(request.deliveryAddress.province);
    const local = request.items.every(item => item.originProvince && normalize(item.originProvince) === destination);
    const kilograms = shippingWeightKg(request.items);
    const base = Number(this.config.get(local ? 'DEMO_LOCAL_FEE' : 'DEMO_REMOTE_FEE') ?? (local ? 20000 : 40000));
    const surcharge = Number(this.config.get('DEMO_EXTRA_KG_FEE') ?? 1000);
    if (![base,surcharge].every(value => Number.isSafeInteger(value) && value >= 0)) throw Error('Invalid shipping rates');
    return base + Math.ceil(Math.max(0,kilograms-20))*surcharge;
  }
}
