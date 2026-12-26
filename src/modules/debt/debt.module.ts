import { Module, type OnModuleInit } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module.js';
import { PaymentProviderCode } from '../../generated/prisma/enums.js';
import { DebtCoreModule } from '../debt-core/debt-core.module.js';
import { OrderPaymentLifecycleHooks } from '../orders/contracts/order-payment-lifecycle.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { SYSTEM_DEBT_ACTOR } from './debt.decorator.js';
import { AdminDebtController } from './controllers/admin-debt.controller.js';
import { BuyerDebtController } from './controllers/buyer-debt.controller.js';
import { VendorDebtController } from './controllers/vendor-debt.controller.js';
import { SigningModule } from '../signing/signing.module.js';
import { DebtAgreementSigningService } from './services/debt-agreement-signing.service.js';
import { DebtCollectionLotService } from './services/debt-collection-lot.service.js';
import { DebtCollectionService } from './services/debt-collection.service.js';
import { DebtExtensionReportService } from './services/debt-extension-report.service.js';
import { DebtHoldAdjustmentService } from './services/debt-hold-adjustment.service.js';
import { DebtJobsService } from './services/debt-jobs.service.js';
import { DebtLedgerService } from './services/debt-ledger.service.js';
import { DebtRecognitionService } from './services/debt-recognition.service.js';
import { DebtSettlementService } from './services/debt-settlement.service.js';

@Module({
  imports: [PrismaModule, DebtCoreModule, OrdersModule, PaymentsModule, SigningModule],
  controllers: [
    BuyerDebtController,
    VendorDebtController,
    AdminDebtController,
  ],
  providers: [
    DebtLedgerService,
    DebtCollectionLotService,
    DebtRecognitionService,
    DebtCollectionService,
    DebtHoldAdjustmentService,
    DebtSettlementService,
    DebtAgreementSigningService,
    DebtExtensionReportService,
    DebtJobsService,
  ],
  exports: [
    DebtLedgerService,
    DebtCollectionLotService,
    DebtRecognitionService,
    DebtCollectionService,
    DebtHoldAdjustmentService,
    DebtSettlementService,
    DebtAgreementSigningService,
    DebtExtensionReportService,
  ],
})
export class DebtModule implements OnModuleInit {
  constructor(
    private readonly lifecycleHooks: OrderPaymentLifecycleHooks,
    private readonly recognition: DebtRecognitionService,
    private readonly collection: DebtCollectionService,
    private readonly collectionLots: DebtCollectionLotService,
  ) {}

  onModuleInit(): void {
    this.lifecycleHooks.onOrderPaymentCaptured((tx, paymentId, receivedAt) =>
      this.collectionLots.recordOrderPaymentLots(tx, paymentId, receivedAt));
    this.lifecycleHooks.onDeliveryAccepted(async (tx, event) => {
      await this.recognition.recognizeOnDeliveryAccepted(tx, {
        vendorOrderId: event.vendorOrderId,
        acceptanceRef: event.acceptanceRef,
        acceptedAt: event.acceptedAt,
        acceptedGoodsAmountVnd: BigInt(event.acceptedGoodsAmountVnd),
        actorUserId: event.actorUserId,
        actorType: event.actorType,
      });
    });

    this.lifecycleHooks.onDebtPayosSettled(async (event) => {
      await this.collection.resolveDebtPayment(
        event.debtPaymentId,
        event.outcome,
        SYSTEM_DEBT_ACTOR,
        event.reason,
        { provider: PaymentProviderCode.PAYOS, reference: event.providerReference, amountVnd: event.amountVnd },
      );
    });
  }
}
