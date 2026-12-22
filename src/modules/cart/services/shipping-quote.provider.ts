import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const SHIPPING_QUOTE_PROVIDER = Symbol('SHIPPING_QUOTE_PROVIDER');

export interface ShippingQuoteRequest {
  vendorId: string;
  items: Array<{
    productId: string;
    quantity: number;
    unit?: string;
    originProvince?: string | null | undefined;
  }>;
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
    const kilograms = request.items.reduce((total,item) => total + (item.unit === 'KG' ? item.quantity : 0),0);
    const base = Number(this.config.get(local ? 'DEMO_LOCAL_FEE' : 'DEMO_REMOTE_FEE') ?? (local ? 20000 : 40000));
    const surcharge = Number(this.config.get('DEMO_EXTRA_KG_FEE') ?? 1000);
    if (![base,surcharge].every(value => Number.isSafeInteger(value) && value >= 0)) throw Error('Invalid shipping rates');
    return base + Math.ceil(Math.max(0,kilograms-20))*surcharge;
  }
}
