import { OverviewController } from './controllers/overview.controller.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module.js';
import { CartModule } from '../cart/cart.module.js';
import { DebtCoreModule } from '../debt-core/debt-core.module.js';
import { AdminOrdersController } from './controllers/admin-orders.controller.js';
import { BuyerOrdersController } from './controllers/buyer-orders.controller.js';
import { VendorOrdersController } from './controllers/vendor-orders.controller.js';
import { OrderPaymentLifecycleHooks } from './contracts/order-payment-lifecycle.js';
import { PaymentIntegrationContractService } from './contracts/payment-integration.contract.js';
import { InventoryReservationService } from './services/inventory-reservation.service.js';
import { OrderExpiryScheduler } from './services/order-expiry.scheduler.js';
import { OrderExpiryService } from './services/order-expiry.service.js';
import { OrderNumberGenerator } from './services/order-number.generator.js';
import { OrdersService } from './services/orders.service.js';
import { VendorOrdersService } from './services/vendor-orders.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';

@Module({
  imports: [PrismaModule, ConfigModule, CartModule, DebtCoreModule, NotificationsModule],
  controllers: [OverviewController, BuyerOrdersController, VendorOrdersController, AdminOrdersController],
  providers: [
    OrdersService,
    VendorOrdersService,
    InventoryReservationService,
    OrderNumberGenerator,
    OrderExpiryService,
    OrderExpiryScheduler,
    OrderPaymentLifecycleHooks,
    PaymentIntegrationContractService,
  ],
  exports: [
    OrdersService,
    VendorOrdersService,
    InventoryReservationService,
    OrderExpiryService,
    OrderPaymentLifecycleHooks,
    PaymentIntegrationContractService,
  ],
})
export class OrdersModule {}
