import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { VendorEligibilityModule } from '../vendor-eligibility/vendor-eligibility.module.js';
import { CartController } from './controllers/cart.controller.js';
import { CheckoutController } from './controllers/checkout.controller.js';
import { CartService } from './services/cart.service.js';
import { CheckoutService } from './services/checkout.service.js';
import { GhnShippingQuoteProvider } from './services/ghn-shipping.provider.js';
import { DemoShippingQuoteProvider, SHIPPING_QUOTE_PROVIDER } from './services/shipping-quote.provider.js';
import { CheckoutQuoteContractService } from './contracts/checkout-quote.contract.js';

@Module({
  imports: [PrismaModule, ConfigModule, VendorEligibilityModule],
  controllers: [CartController, CheckoutController],
  providers: [
    CartService,
    CheckoutService,
    CheckoutQuoteContractService,
    DemoShippingQuoteProvider,
    {
      provide: SHIPPING_QUOTE_PROVIDER,
      useClass: GhnShippingQuoteProvider,
    },
  ],
  exports: [
    CartService,
    CheckoutService,
    CheckoutQuoteContractService,
    SHIPPING_QUOTE_PROVIDER,
  ],
})
export class CartModule {}
