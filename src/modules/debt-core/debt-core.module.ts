import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { CartModule } from '../cart/cart.module.js';
import { AdminCreditController } from './controllers/admin-credit.controller.js';
import { BuyerCreditController } from './controllers/buyer-credit.controller.js';
import { CreditReservationService } from './credit-reservation.service.js';
import { CreditService } from './credit.service.js';
import { DebtCheckoutService } from './debt-checkout.service.js';

@Module({
  imports: [PrismaModule, ConfigModule, CartModule],
  controllers: [BuyerCreditController, AdminCreditController],
  providers: [CreditService, CreditReservationService, DebtCheckoutService],
  exports: [CreditService, CreditReservationService, DebtCheckoutService],
})
export class DebtCoreModule {}
