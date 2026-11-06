import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { DevMockPaymentsController } from './controllers/dev-mock-payments.controller.js';
import { PaymentsModule } from './payments.module.js';
import { MockPaymentSimulatorService } from './services/mock-payment-simulator.service.js';

/** Chỉ được nạp qua ConditionalModule khi isMockPaymentEnabled() đúng. */
@Module({
  imports: [PrismaModule, ConfigModule, OrdersModule, PaymentsModule],
  controllers: [DevMockPaymentsController],
  providers: [MockPaymentSimulatorService],
})
export class MockPaymentsDevModule {}
