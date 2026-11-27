import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import type { CollectionLot, Payable } from '../../../generated/prisma/client.js';
import {
  CollectionLedgerEntryType,
  CollectionLotStatus,
  DebtBucket,
  DebtLedgerEntryType,
  DebtType,
  OrderActorType,
  PayableBasisType,
  VendorAgreementStatus,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { computeVietnamDueAt } from '../../debt-core/debt-allocation.util.js';
import { lockPayables } from '../../debt-core/debt-lock.js';
import {
  enqueueDebtOutbox,
  maxBigInt,
  minBigInt,
  recordDebtAudit,
} from '../debt.helpers.js';
import { DebtLedgerService } from './debt-ledger.service.js';

export interface RecordVerifiedCollectionLotParams {
  paymentAllocationId?: string | null;
  debtPaymentAllocationId?: string | null;
  paymentId?: string | null;
  debtPaymentId?: string | null;
  vendorId: string;
  buyerId: string;
  vendorOrderId: string;
  goodsReceivedVnd: bigint;
  receivedAt: Date;
  commissionRateBps?: number;
  commissionPolicyVersionId?: string;
  verifiedSourceRef: string;
  acceptanceRef?: string;
  vendorTermDays?: number;
  actorUserId?: string | null;
}

export interface RecordVerifiedCollectionLotResult {
  idempotent: boolean;
  lot: CollectionLot;
  payable: Payable | null;
}

export interface RecognizePendingLotsResult {
  lots: CollectionLot[];
  payables: Payable[];
  overpaidRefundVnd: bigint;
}

const DEFAULT_VENDOR_COMMISSION_BPS = 500;
const DEFAULT_VENDOR_PAYABLE_TERM_DAYS = 7;

@Injectable()
export class DebtCollectionLotService {
  constructor(
    private readonly ledger: DebtLedgerService,
    private readonly config: ConfigService,
  ) {}

  async recordOrderPaymentLots(tx: PrismaTransactionClient, paymentId: string, receivedAt: Date): Promise<void> {
    const allocations = await tx.paymentAllocation.findMany({
      where: { paymentId, merchandiseAmountVnd: { gt: 0n } },
      include: { vendorOrder: { select: { vendorId: true, parentOrder: { select: { buyerId: true } } } } },
    });
    for (const allocation of allocations) {
      await this.recordVerifiedCollectionLot(tx, {
        paymentAllocationId: allocation.id,
        paymentId,
        vendorOrderId: allocation.vendorOrderId,
        vendorId: allocation.vendorOrder.vendorId,
        buyerId: allocation.vendorOrder.parentOrder.buyerId,
        goodsReceivedVnd: allocation.merchandiseAmountVnd,
        receivedAt,
        verifiedSourceRef: `payment:${paymentId}:alloc:${allocation.id}`,
      });
    }
  }

  async flagReversedPaymentLots(tx: PrismaTransactionClient, debtPaymentId: string, occurredAt: Date): Promise<void> {
    const lots = await tx.collectionLot.findMany({ where: { debtPaymentId }, include: { payable: true } });
    await lockPayables(tx, lots.flatMap((lot) => lot.payable ? [lot.payable.id] : []));
    for (const lot of lots) {
      await tx.collectionLot.update({
        where: { id: lot.id },
        data: { status: CollectionLotStatus.REVERSED, version: { increment: 1 } },
      });
      await this.appendCollectionLedger(tx, {
        lotId: lot.id,
        entryType: CollectionLedgerEntryType.REVERSED,
        amountVnd: lot.goodsReceivedVnd,
        component: 'GROSS',
        sourceRef: debtPaymentId,
        idempotencyKey: `lot_reverse:${lot.id}`,
        occurredAt,
      });
      if (!lot.payable) continue;
      const payable = await tx.payable.findUniqueOrThrow({ where: { id: lot.payable.id } });
      const canReverseImmediately = payable.availableAmountVnd === payable.originalAmountVnd &&
        payable.outstandingAmountVnd === payable.originalAmountVnd;
      if (!canReverseImmediately) {
        await enqueueDebtOutbox(tx, 'CollectionPayableReconciliationRequired', payable.id, {
          payableId: payable.id,
          lotId: lot.id,
          debtPaymentId,
        });
        continue;
      }
      const reverseAmount = payable.outstandingAmountVnd;
      if (reverseAmount === 0n) continue;
      await tx.payable.update({
        where: { id: payable.id },
        data: { availableAmountVnd: 0n, outstandingAmountVnd: 0n, version: { increment: 1 } },
      });
      await this.ledger.appendEntry(tx, {
        debtType: DebtType.AP,
        payableId: payable.id,
        entryType: DebtLedgerEntryType.AP_ADJUSTMENT_DECREASE,
        signedAmountVnd: -reverseAmount,
        fromBucket: DebtBucket.AVAILABLE,
        movementAmountVnd: reverseAmount,
        referenceType: 'DEBT_PAYMENT_REVERSAL',
        referenceId: debtPaymentId,
        idempotencyKey: `ap_reverse:lot:${lot.id}`,
        effectiveAt: occurredAt,
      });
      await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);
    }
  }

  async recordVerifiedCollectionLot(
    tx: PrismaTransactionClient,
    params: RecordVerifiedCollectionLotParams,
  ): Promise<RecordVerifiedCollectionLotResult> {
    if (params.goodsReceivedVnd <= 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Số tiền hàng thực thu để tạo CollectionLot phải lớn hơn 0',
        HttpStatus.BAD_REQUEST,
      );
    }

    const existing = params.paymentAllocationId
      ? await tx.collectionLot.findUnique({
          where: { paymentAllocationId: params.paymentAllocationId },
          include: { payable: true },
        })
      : params.debtPaymentAllocationId
        ? await tx.collectionLot.findUnique({
            where: { debtPaymentAllocationId: params.debtPaymentAllocationId },
            include: { payable: true },
          })
        : null;

    if (existing) {
      if (
        existing.goodsReceivedVnd !== params.goodsReceivedVnd ||
        existing.vendorOrderId !== params.vendorOrderId
      ) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
          'CollectionLot đã tồn tại cho allocation này với nội dung khác',
          HttpStatus.CONFLICT,
        );
      }
      return {
        idempotent: true,
        lot: existing,
        payable: existing.payable ?? null,
      };
    }

    const vendorOrder = await tx.vendorOrder.findUnique({
      where: { id: params.vendorOrderId },
      select: {
        id: true,
        vendorId: true,
        acceptedAt: true,
        acceptedGoodsAmountVnd: true,
        acceptanceRef: true,
        paymentTermsSnapshot: true,
      },
    });
    if (!vendorOrder) {
      throw new AppException(
        ErrorCode.ORDER_NOT_FOUND,
        'Không tìm thấy đơn hàng nhà cung cấp để ghi nhận CollectionLot',
        HttpStatus.NOT_FOUND,
      );
    }

    const firstLot = await tx.collectionLot.findFirst({
      where: { vendorOrderId: vendorOrder.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { commissionRateBps: true, commissionPolicyVersionId: true },
    });
    const commissionRateBps = firstLot?.commissionRateBps ?? params.commissionRateBps ?? this.readCommissionRateBps();
    const commissionPolicyVersionId = firstLot?.commissionPolicyVersionId ?? params.commissionPolicyVersionId ??
      (await this.resolveCommissionPolicyVersionId(tx, vendorOrder));

    const createdLot = await tx.collectionLot.create({
      data: {
        paymentAllocationId: params.paymentAllocationId ?? null,
        debtPaymentAllocationId: params.debtPaymentAllocationId ?? null,
        paymentId: params.paymentId ?? null,
        debtPaymentId: params.debtPaymentId ?? null,
        vendorId: params.vendorId,
        buyerId: params.buyerId,
        vendorOrderId: params.vendorOrderId,
        goodsReceivedVnd: params.goodsReceivedVnd,
        receivedAt: params.receivedAt,
        commissionRateBps,
        commissionPolicyVersionId,
        eligibleGrossVnd: 0n,
        commissionNetVnd: 0n,
        vendorEntitlementVnd: 0n,
        refundedGrossVnd: 0n,
        status: CollectionLotStatus.PENDING_ELIGIBILITY,
        verifiedSourceRef: params.verifiedSourceRef,
      },
    });

    await this.appendCollectionLedger(tx, {
      lotId: createdLot.id,
      entryType: CollectionLedgerEntryType.LOT_CREATED,
      amountVnd: params.goodsReceivedVnd,
      component: 'GROSS',
      sourceRef: params.verifiedSourceRef,
      idempotencyKey: `lot_created:${createdLot.id}`,
      occurredAt: params.receivedAt,
    });

    if (vendorOrder.acceptedAt === null) {
      return {
        idempotent: false,
        lot: createdLot,
        payable: null,
      };
    }

    const existingLots = await tx.collectionLot.findMany({
      where: {
        vendorOrderId: params.vendorOrderId,
        id: { not: createdLot.id },
        status: { notIn: [CollectionLotStatus.PENDING_ELIGIBILITY, CollectionLotStatus.REVERSED] },
      },
      select: { eligibleGrossVnd: true, commissionNetVnd: true },
    });

    const cumulativeBefore = existingLots.reduce(
      (sum, item) => sum + item.eligibleGrossVnd,
      0n,
    );
    const commissionBefore = existingLots.reduce(
      (sum, item) => sum + item.commissionNetVnd,
      0n,
    );

    const acceptedGoodsAmountVnd = vendorOrder.acceptedGoodsAmountVnd ?? 0n;
    const promoted = await this.promoteLotWithCumulativeCommission(tx, {
      lot: createdLot,
      acceptedGoodsAmountVnd,
      cumulativeBefore,
      commissionBefore,
      effectiveAt: params.receivedAt,
      vendorTermDays: params.vendorTermDays ?? this.readVendorPayableTermDays(),
      acceptanceRef:
        params.acceptanceRef ??
        vendorOrder.acceptanceRef ??
        `LOT-${createdLot.id.slice(0, 8)}`,
      actorUserId: params.actorUserId ?? null,
    });

    return {
      idempotent: false,
      lot: promoted.lot,
      payable: promoted.payable,
    };
  }

  async recognizePendingLotsOnAcceptance(
    tx: PrismaTransactionClient,
    vendorOrderId: string,
    acceptedGoodsAmountVnd: bigint,
    acceptedAt: Date,
    vendorTermDays?: number,
    actorUserId?: string | null,
  ): Promise<RecognizePendingLotsResult> {
    const vendorOrder = await tx.vendorOrder.findUnique({
      where: { id: vendorOrderId },
      select: {
        id: true,
        vendorId: true,
        parentOrderId: true,
        acceptanceRef: true,
        parentOrder: { select: { buyerId: true } },
      },
    });
    if (!vendorOrder) {
      throw new AppException(
        ErrorCode.ORDER_NOT_FOUND,
        'Không tìm thấy đơn hàng nhà cung cấp',
        HttpStatus.NOT_FOUND,
      );
    }

    const allLots = await tx.collectionLot.findMany({
      where: { vendorOrderId },
      orderBy: [{ receivedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      include: { payable: true },
    });

    let cumulativeBefore = 0n;
    let commissionBefore = 0n;
    for (const lot of allLots) {
      if (lot.status !== CollectionLotStatus.PENDING_ELIGIBILITY) {
        cumulativeBefore += lot.eligibleGrossVnd;
        commissionBefore += lot.commissionNetVnd;
      }
    }

    const termDays = vendorTermDays ?? this.readVendorPayableTermDays();
    const acceptanceRef =
      vendorOrder.acceptanceRef ?? `ACC-${vendorOrder.id.slice(0, 8)}`;

    const updatedLots: CollectionLot[] = [];
    const createdPayables: Payable[] = [];
    let overpaidRefundVnd = 0n;

    for (const lot of allLots) {
      if (lot.status !== CollectionLotStatus.PENDING_ELIGIBILITY) {
        updatedLots.push(lot);
        if (lot.payable) {
          createdPayables.push(lot.payable);
        }
        continue;
      }

      const promoted = await this.promoteLotWithCumulativeCommission(tx, {
        lot,
        acceptedGoodsAmountVnd,
        cumulativeBefore,
        commissionBefore,
        effectiveAt: acceptedAt,
        vendorTermDays: termDays,
        acceptanceRef,
        actorUserId: actorUserId ?? null,
      });

      cumulativeBefore = promoted.nextCumulative;
      commissionBefore = promoted.nextCommission;
      overpaidRefundVnd += promoted.refundedGrossDelta;
      updatedLots.push(promoted.lot);
      if (promoted.payable) {
        createdPayables.push(promoted.payable);
      }
    }

    if (overpaidRefundVnd > 0n) {
      await recordDebtAudit(tx, {
        actor: {
          type: actorUserId ? OrderActorType.ADMIN : OrderActorType.SYSTEM,
          userId: actorUserId ?? null,
        },
        action: 'OVERPAID_UPFRONT_REFUND_REQUIRED',
        objectType: 'VENDOR_ORDER',
        objectId: vendorOrder.id,
        reason: 'Tiền hàng đã thu trước vượt quá giá trị nghiệm thu thực tế',
        afterData: {
          acceptanceRef,
          acceptedGoodsAmountVnd: acceptedGoodsAmountVnd.toString(),
          refundDueVnd: overpaidRefundVnd.toString(),
        },
      });

      await enqueueDebtOutbox(tx, 'OverpaidRefundRequired', vendorOrder.id, {
        vendorOrderId: vendorOrder.id,
        parentOrderId: vendorOrder.parentOrderId,
        buyerId: vendorOrder.parentOrder.buyerId,
        acceptanceRef,
        refundDueVnd: overpaidRefundVnd.toString(),
      });
    }

    return {
      lots: updatedLots,
      payables: createdPayables,
      overpaidRefundVnd,
    };
  }

  private async promoteLotWithCumulativeCommission(
    tx: PrismaTransactionClient,
    input: {
      lot: CollectionLot;
      acceptedGoodsAmountVnd: bigint;
      cumulativeBefore: bigint;
      commissionBefore: bigint;
      effectiveAt: Date;
      vendorTermDays: number;
      acceptanceRef: string;
      actorUserId: string | null;
    },
  ): Promise<{
    lot: CollectionLot;
    payable: Payable | null;
    nextCumulative: bigint;
    nextCommission: bigint;
    refundedGrossDelta: bigint;
  }> {
    const { lot, acceptedGoodsAmountVnd, cumulativeBefore, commissionBefore } =
      input;
    const remainingEligible = maxBigInt(
      0n,
      acceptedGoodsAmountVnd - cumulativeBefore,
    );
    const eligibleGoodsDelta = minBigInt(lot.goodsReceivedVnd, remainingEligible);
    const refundedGrossDelta = lot.goodsReceivedVnd - eligibleGoodsDelta;

    if (eligibleGoodsDelta <= 0n) {
      const refundedLot = await tx.collectionLot.update({
        where: { id: lot.id },
        data: {
          eligibleGrossVnd: 0n,
          commissionNetVnd: 0n,
          vendorEntitlementVnd: 0n,
          refundedGrossVnd: refundedGrossDelta,
          status: CollectionLotStatus.REFUNDED,
          version: { increment: 1 },
        },
      });

      if (refundedGrossDelta > 0n) {
        await this.appendCollectionLedger(tx, {
          lotId: lot.id,
          entryType: CollectionLedgerEntryType.REFUND_REDUCED,
          amountVnd: refundedGrossDelta,
          component: 'REFUNDED_GROSS',
          sourceRef: input.acceptanceRef,
          idempotencyKey: `lot_refund:${lot.id}`,
          occurredAt: input.effectiveAt,
        });
      }

      return {
        lot: refundedLot,
        payable: null,
        nextCumulative: cumulativeBefore,
        nextCommission: commissionBefore,
        refundedGrossDelta,
      };
    }

    const cumulativeAfter = cumulativeBefore + eligibleGoodsDelta;
    const cumulativeCommissionAfter =
      (cumulativeAfter * BigInt(lot.commissionRateBps) + 5000n) / 10000n;
    const commissionDelta = cumulativeCommissionAfter - commissionBefore;
    const netVendorDelta = eligibleGoodsDelta - commissionDelta;

    const updatedLot = await tx.collectionLot.update({
      where: { id: lot.id },
      data: {
        eligibleGrossVnd: eligibleGoodsDelta,
        commissionNetVnd: commissionDelta,
        vendorEntitlementVnd: netVendorDelta,
        refundedGrossVnd: refundedGrossDelta,
        status: CollectionLotStatus.AVAILABLE,
        version: { increment: 1 },
      },
    });

    await this.appendCollectionLedger(tx, {
      lotId: lot.id,
      entryType: CollectionLedgerEntryType.ELIGIBILITY_RECOGNIZED,
      amountVnd: eligibleGoodsDelta,
      component: 'ELIGIBLE_GROSS',
      sourceRef: input.acceptanceRef,
      idempotencyKey: `lot_elig:${lot.id}`,
      occurredAt: input.effectiveAt,
    });

    await this.appendCollectionLedger(tx, {
      lotId: lot.id,
      entryType: CollectionLedgerEntryType.COMMISSION_RECOGNIZED,
      amountVnd: commissionDelta,
      component: 'COMMISSION',
      sourceRef: input.acceptanceRef,
      idempotencyKey: `lot_comm:${lot.id}`,
      occurredAt: input.effectiveAt,
    });

    await this.appendCollectionLedger(tx, {
      lotId: lot.id,
      entryType: CollectionLedgerEntryType.SP_CREATED,
      amountVnd: netVendorDelta,
      component: 'VENDOR_ENTITLEMENT',
      sourceRef: input.acceptanceRef,
      idempotencyKey: `lot_sp:${lot.id}`,
      occurredAt: input.effectiveAt,
    });

    if (refundedGrossDelta > 0n) {
      await this.appendCollectionLedger(tx, {
        lotId: lot.id,
        entryType: CollectionLedgerEntryType.REFUND_REDUCED,
        amountVnd: refundedGrossDelta,
        component: 'REFUNDED_GROSS',
        sourceRef: input.acceptanceRef,
        idempotencyKey: `lot_refund:${lot.id}`,
        occurredAt: input.effectiveAt,
      });
    }

    const dueAt = computeVietnamDueAt(input.effectiveAt, input.vendorTermDays);
    const payable = await tx.payable.create({
      data: {
        vendorId: lot.vendorId,
        vendorOrderId: lot.vendorOrderId,
        collectionLotId: lot.id,
        acceptanceRef: input.acceptanceRef,
        contractVersionId: lot.commissionPolicyVersionId,
        basisType: PayableBasisType.SUPPLY_PRICE,
        basisAmountVnd: eligibleGoodsDelta,
        commissionNetVnd: commissionDelta,
        originalAmountVnd: netVendorDelta,
        outstandingAmountVnd: netVendorDelta,
        pendingAmountVnd: 0n,
        heldAmountVnd: 0n,
        availableAmountVnd: netVendorDelta,
        finalizedUnpaidAmountVnd: 0n,
        recognizedAt: input.effectiveAt,
        eligibleAt: input.effectiveAt,
        dueAt,
      },
    });

    if (netVendorDelta > 0n) {
      await this.ledger.appendEntry(tx, {
        debtType: DebtType.AP,
        payableId: payable.id,
        entryType: DebtLedgerEntryType.AP_RECOGNIZED,
        signedAmountVnd: netVendorDelta,
        toBucket: DebtBucket.AVAILABLE,
        movementAmountVnd: netVendorDelta,
        referenceType: 'COLLECTION_LOT',
        referenceId: lot.id,
        idempotencyKey: `ap_rec:lot:${lot.id}`,
        effectiveAt: input.effectiveAt,
        createdByUserId: input.actorUserId,
        reason: `Ghi nhận Settlement Payable (SP) từ CollectionLot ${lot.id}`,
      });
    }

    await this.ledger.verifyObligationLedgerConsistency(
      tx,
      DebtType.AP,
      payable.id,
    );

    return {
      lot: updatedLot,
      payable,
      nextCumulative: cumulativeAfter,
      nextCommission: cumulativeCommissionAfter,
      refundedGrossDelta,
    };
  }

  private async appendCollectionLedger(
    tx: PrismaTransactionClient,
    input: {
      lotId: string;
      entryType: CollectionLedgerEntryType;
      amountVnd: bigint;
      component: string;
      sourceRef: string;
      idempotencyKey: string;
      occurredAt: Date;
    },
  ) {
    const existing = await tx.collectionLedgerEntry.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      return existing;
    }
    return tx.collectionLedgerEntry.create({
      data: {
        lotId: input.lotId,
        entryType: input.entryType,
        amountVnd: input.amountVnd,
        component: input.component,
        sourceRef: input.sourceRef,
        idempotencyKey: input.idempotencyKey,
        occurredAt: input.occurredAt,
      },
    });
  }

  readCommissionRateBps(): number {
    const raw = Number(
      this.config.get<string>('DEFAULT_VENDOR_COMMISSION_BPS') ??
        String(DEFAULT_VENDOR_COMMISSION_BPS),
    );
    if (!Number.isSafeInteger(raw) || raw < 0 || raw > 10000) {
      return DEFAULT_VENDOR_COMMISSION_BPS;
    }
    return raw;
  }

  readVendorPayableTermDays(): number {
    const raw = Number(
      this.config.get<string>('DEFAULT_VENDOR_PAYABLE_TERM_DAYS') ??
        String(DEFAULT_VENDOR_PAYABLE_TERM_DAYS),
    );
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      return DEFAULT_VENDOR_PAYABLE_TERM_DAYS;
    }
    return raw;
  }

  private async resolveCommissionPolicyVersionId(
    tx: PrismaTransactionClient,
    vendorOrder: { vendorId: string; paymentTermsSnapshot: unknown },
  ): Promise<string> {
    const snapshot = vendorOrder.paymentTermsSnapshot;
    if (
      snapshot &&
      typeof snapshot === 'object' &&
      'contractVersionId' in snapshot &&
      typeof snapshot.contractVersionId === 'string'
    ) {
      return snapshot.contractVersionId;
    }

    const activeAgreement = await tx.vendorAgreement.findFirst({
      where: {
        vendorId: vendorOrder.vendorId,
        status: VendorAgreementStatus.SIGNED,
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: new Date() } }] },
          { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: new Date() } }] },
        ],
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });

    return activeAgreement?.id ?? 'CONTRACT-DEFAULT';
  }
}
