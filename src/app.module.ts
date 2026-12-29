import { MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { ConditionalModule, ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { ResponseInterceptor } from './common/interceptors/response.interceptor.js';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware.js';
import { validateEnvironment } from './config/environment.js';
import { PrismaModule } from './database/prisma.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { VendorOnboardingModule } from './modules/vendor-onboarding/vendor-onboarding.module.js';
import { AgreementModule } from './modules/agreements/agreement.module.js';
import { AdminVendorReviewModule } from './modules/admin-vendor-review/admin-vendor-review.module.js';
import { VendorEligibilityModule } from './modules/vendor-eligibility/vendor-eligibility.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { CartModule } from './modules/cart/cart.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { RecurringOrdersModule } from './modules/recurring-orders/recurring-orders.module.js';
import { MockPaymentsDevModule } from './modules/payments/mock-payments-dev.module.js';
import { isMockPaymentEnabled } from './modules/payments/mock-payment.config.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { DebtCoreModule } from './modules/debt-core/debt-core.module.js';
import { DebtModule } from './modules/debt/debt.module.js';
import { DevDebtModule } from './modules/debt/dev-debt.module.js';
import { DemandForecastModule } from './modules/demand-forecast/demand-forecast.module.js';
import { AssistantModule } from './modules/assistant/assistant.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuthModule,
    UsersModule,
    VendorOnboardingModule,
    AgreementModule,
    AdminVendorReviewModule,
    VendorEligibilityModule,
    ProductsModule,
    CartModule,
    OrdersModule,
    RecurringOrdersModule,
    PaymentsModule,
    DebtCoreModule,
    DebtModule,
    DemandForecastModule,
    AssistantModule,
    NotificationsModule,
    // Simulation routes are not registered at all unless explicitly allowed.
    ConditionalModule.registerWhen(MockPaymentsDevModule, (env) => isMockPaymentEnabled(env)),
    ConditionalModule.registerWhen(DevDebtModule, (env) => isMockPaymentEnabled(env)),
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('{*path}');
  }
}
