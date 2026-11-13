import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { AdminPaymentsController } from './controllers/admin-payments.controller.js';
import { BuyerPaymentsController } from './controllers/buyer-payments.controller.js';
import { PayosController } from './controllers/payos.controller.js';
import { MockPaymentProvider } from './providers/mock-payment.provider.js';
import { PAYMENT_PROVIDER } from './providers/payment-provider.js';
import { PaymentProcessingService } from './services/payment-processing.service.js';
import { PaymentRefundService } from './services/payment-refund.service.js';
import { PaymentsService } from './services/payments.service.js';
import { PayosService } from './services/payos.service.js';

@Module({
  imports: [PrismaModule, ConfigModule, OrdersModule],
  controllers: [BuyerPaymentsController, AdminPaymentsController, PayosController],
  providers: [
    PaymentsService,
    PaymentProcessingService,
    PaymentRefundService,
    PayosService,
    MockPaymentProvider,
    {
      provide: PAYMENT_PROVIDER,
      useClass: MockPaymentProvider,
    },
  ],
  exports: [PaymentsService, PaymentProcessingService, PaymentRefundService, PayosService, PAYMENT_PROVIDER],
})
export class PaymentsModule {}
