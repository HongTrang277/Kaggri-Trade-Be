import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const SHIPPING_QUOTE_PROVIDER = Symbol('SHIPPING_QUOTE_PROVIDER');

export interface ShippingQuoteRequest {
  vendorId: string;
  items: Array<{
    productId: string;
    quantity: number;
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

  constructor(config: ConfigService) {
    const raw = config.get<string | number>('DEMO_SHIPPING_FEE_PER_VENDOR_VND');
    this.defaultFee = raw ? Number(raw) : 30000;
  }

  async calculateShippingFee(_request: ShippingQuoteRequest): Promise<number> {
    // Ước tính phí giao hàng demo cố định theo từng Vendor group
    return this.defaultFee;
  }
}
