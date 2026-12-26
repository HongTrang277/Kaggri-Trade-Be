import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { CartModule } from '../cart/cart.module.js';
import { BuyerRecurringOrdersController, VendorRecurringOrdersController } from './recurring-orders.controllers.js';
import { RecurringOrdersScheduler } from './recurring-orders.scheduler.js';
import { RecurringOrdersService } from './recurring-orders.service.js';

@Module({
  imports: [PrismaModule, ConfigModule, CartModule],
  controllers: [BuyerRecurringOrdersController, VendorRecurringOrdersController],
  providers: [RecurringOrdersService, RecurringOrdersScheduler],
})
export class RecurringOrdersModule {}
