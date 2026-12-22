import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { CartModule } from '../cart/cart.module.js';
import { AdminCreditController } from './controllers/admin-credit.controller.js';
import { BuyerCreditController } from './controllers/buyer-credit.controller.js';
import { VendorCreditController } from './controllers/vendor-credit.controller.js';
import { CreditReservationService } from './credit-reservation.service.js';
import { CreditService } from './credit.service.js';
import { DebtCheckoutService } from './debt-checkout.service.js';
import { SalesPaymentPolicyService } from './sales-payment-policy.service.js';

@Module({
  imports: [PrismaModule, ConfigModule, CartModule],
  controllers: [BuyerCreditController, AdminCreditController, VendorCreditController],
  providers: [CreditService, CreditReservationService, DebtCheckoutService, SalesPaymentPolicyService],
  exports: [CreditService, CreditReservationService, DebtCheckoutService, SalesPaymentPolicyService],
})
export class DebtCoreModule {}
