import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import type { Payable, Receivable } from '../../../generated/prisma/client.js';
import {
  CreditReservationStatus,
  DebtLedgerEntryType,
  DebtPaymentMode,
  DebtRecordStatus,
  DebtType,
  OrderActorType,
  OrderFinancialStatus,
  PaymentStatus,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { computeVietnamDueAt } from '../../debt-core/debt-allocation.util.js';
import {
  lockCreditAccounts,
  lockVendorOrders,
} from '../../debt-core/debt-lock.js';
import { enqueueDebtOutbox, maxBigInt, recordDebtAudit } from '../debt.helpers.js';
import { DebtCollectionLotService } from './debt-collection-lot.service.js';
import { DebtLedgerService } from './debt-ledger.service.js';

export interface RecognizeOnDeliveryAcceptedInput {
  vendorOrderId: string;
  acceptanceRef: string;
  acceptedAt: Date;
  acceptedGoodsAmountVnd: bigint;
  actorUserId?: string | null;
  actorType?: OrderActorType;
}

export interface RecognizeOnDeliveryAcceptedResult {
  idempotent: boolean;
  receivable: Receivable | null;
  payable: Payable | null;
  payables: Payable[];
  arAmountVnd: bigint;
  apAmountVnd: bigint;
  refundDueVnd: bigint;
}

/**
 * Ghi nhận công nợ phải thu (AR) khi nghiệm thu giao hàng và thúc đẩy CollectionLot
 * đã thực thu sang Settlement Payable (SP). Không tạo SP từ phần tín dụng chưa thu tiền.
 * Khóa hạn mức theo cặp trước khi khóa VendorOrder và chuyển reservation thành AR.
 */
@Injectable()
export class DebtRecognitionService {
  constructor(
    private readonly ledger: DebtLedgerService,
    private readonly collectionLots: DebtCollectionLotService,
  ) {}

  async recognizeOnDeliveryAccepted(
    tx: PrismaTransactionClient,
    input: RecognizeOnDeliveryAcceptedInput,
  ): Promise<RecognizeOnDeliveryAcceptedResult> {
    if (input.acceptedGoodsAmountVnd < 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Giá trị hàng nghiệm thu không được âm',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!input.acceptanceRef?.trim()) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Thiếu mã nghiệm thu acceptanceRef',
        HttpStatus.BAD_REQUEST,
      );
    }

    const preLookup = await tx.vendorOrder.findUnique({
      where: { id: input.vendorOrderId },
      select: {
        id: true,
        vendorId: true,
        creditorVendorId: true,
        creditAccountId: true,
        paymentMode: true,
        parentOrder: { select: { buyerId: true } },
      },
    });
    if (!preLookup) {
      throw new AppException(
        ErrorCode.ORDER_NOT_FOUND,
        'Không tìm thấy đơn hàng nhà cung cấp để ghi nhận công nợ',
        HttpStatus.NOT_FOUND,
      );
    }

    const preCreditorVendorId = preLookup.creditorVendorId ?? preLookup.vendorId;
    const creditAccount = preLookup.creditAccountId
      ? await tx.creditAccount.findUnique({
          where: { id: preLookup.creditAccountId },
          select: { id: true, activePolicyVersionId: true },
        })
      : preLookup.paymentMode === DebtPaymentMode.FULL_PAYMENT
        ? null
        : await tx.creditAccount.findUnique({
            where: {
              buyerId_vendorId: {
                buyerId: preLookup.parentOrder.buyerId,
                vendorId: preCreditorVendorId,
              },
            },
            select: { id: true, activePolicyVersionId: true },
          });

    if (creditAccount) {
      await lockCreditAccounts(tx, [creditAccount.id]);
    }
    await lockVendorOrders(tx, [input.vendorOrderId]);

    const existingReceivable = await tx.receivable.findUnique({
      where: {
        vendorOrderId_acceptanceRef: {
          vendorOrderId: input.vendorOrderId,
          acceptanceRef: input.acceptanceRef,
        },
      },
    });
    const existingPayables = await tx.payable.findMany({
      where: {
        vendorOrderId: input.vendorOrderId,
        acceptanceRef: input.acceptanceRef,
      },
      orderBy: { createdAt: 'asc' },
    });
    if (existingReceivable || existingPayables.length > 0) {
      return {
        idempotent: true,
        receivable: existingReceivable,
        payable: existingPayables[0] ?? null,
        payables: existingPayables,
        arAmountVnd: existingReceivable?.originalAmountVnd ?? 0n,
        apAmountVnd: existingPayables.reduce(
          (sum, p) => sum + p.originalAmountVnd,
          0n,
        ),
        refundDueVnd: 0n,
      };
    }

    const vendorOrder = await tx.vendorOrder.findUnique({
      where: { id: input.vendorOrderId },
      include: {
        parentOrder: true,
        creditReservations: {
          where: {
            status: {
              in: [
                CreditReservationStatus.RESERVED,
                CreditReservationStatus.COMMITTED,
                CreditReservationStatus.PARTIALLY_CONSUMED,
              ],
            },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!vendorOrder) {
      throw new AppException(
        ErrorCode.ORDER_NOT_FOUND,
        'Không tìm thấy đơn hàng nhà cung cấp',
        HttpStatus.NOT_FOUND,
      );
    }

    const isFinanciallyAuthorized =
      vendorOrder.financialStatus === OrderFinancialStatus.FINANCIAL_AUTHORIZED ||
      vendorOrder.parentOrder.paymentStatus === PaymentStatus.SUCCEEDED;
    if (!isFinanciallyAuthorized) {
      throw new AppException(
        ErrorCode.INVALID_TRANSITION,
        'Đơn hàng chưa hoàn tất xác thực tài chính trước khi nghiệm thu',
        HttpStatus.CONFLICT,
      );
    }

    if (input.acceptedGoodsAmountVnd > vendorOrder.merchandiseSubtotalVnd) {
      throw new AppException(
        ErrorCode.SNAPSHOT_CHANGED,
        'Giá trị hàng nghiệm thu vượt quá giá trị hàng gốc của đơn hàng, cần phê duyệt bổ sung',
        HttpStatus.CONFLICT,
      );
    }

    const creditorVendorId = vendorOrder.creditorVendorId ?? vendorOrder.vendorId;
    const resolvedCreditAccountId =
      vendorOrder.creditAccountId ?? creditAccount?.id ?? null;

    const verifiedUpfrontGoodsVnd =
      vendorOrder.paymentMode === DebtPaymentMode.FULL_PAYMENT &&
      vendorOrder.requiredUpfrontGoodsVnd === 0n
        ? vendorOrder.merchandiseSubtotalVnd
        : vendorOrder.requiredUpfrontGoodsVnd;

    const deferredShippingFeeVnd =
      vendorOrder.paymentMode === DebtPaymentMode.FULL_CREDIT
        ? (vendorOrder.shippingFeeVnd ?? 0n)
        : 0n;

    const diff =
      input.acceptedGoodsAmountVnd +
      deferredShippingFeeVnd -
      verifiedUpfrontGoodsVnd;
    const arAmountVnd = diff > 0n ? diff : 0n;
    const refundDueVnd = diff < 0n ? -diff : 0n;

    const committedCreditVnd = vendorOrder.creditReservations.reduce(
      (sum, item) => sum + item.remainingAmountVnd,
      0n,
    );

    if (arAmountVnd > 0n) {
      if (vendorOrder.paymentMode === DebtPaymentMode.FULL_PAYMENT) {
        throw new AppException(
          ErrorCode.SNAPSHOT_CHANGED,
          'Đơn trả trước 100% không được phát sinh khoản phải thu AR',
          HttpStatus.CONFLICT,
        );
      }
      if (!resolvedCreditAccountId) {
        throw new AppException(
          ErrorCode.CREDIT_NOT_APPROVED,
          'Không tìm thấy tài khoản tín dụng giữa Buyer và Vendor để ghi nhận AR',
          HttpStatus.CONFLICT,
        );
      }
      if (arAmountVnd > committedCreditVnd) {
        throw new AppException(
          ErrorCode.SNAPSHOT_CHANGED,
          'Giá trị AR vượt quá hạn mức tín dụng đã cam kết trên đơn hàng',
          HttpStatus.CONFLICT,
          {
            arAmountVnd: arAmountVnd.toString(),
            committedCreditVnd: committedCreditVnd.toString(),
          },
        );
      }
    }

    let createdReceivable: Receivable | null = null;

    if (arAmountVnd > 0n) {
      const policyVersionId =
        vendorOrder.policyVersionId ??
        vendorOrder.parentOrder.policyVersionId ??
        vendorOrder.creditReservations[0]?.policyVersionId ??
        creditAccount?.activePolicyVersionId;

      if (!policyVersionId) {
        throw new AppException(
          ErrorCode.INVALID_POLICY,
          'Không tìm thấy phiên bản chính sách tín dụng để ghi nhận AR',
          HttpStatus.CONFLICT,
        );
      }

      const policyVersion = await tx.creditPolicyVersion.findUnique({
        where: { id: policyVersionId },
      });
      if (!policyVersion) {
        throw new AppException(
          ErrorCode.INVALID_POLICY,
          'Phiên bản chính sách tín dụng không tồn tại',
          HttpStatus.CONFLICT,
        );
      }

      const termsSnapshot = vendorOrder.paymentTermsSnapshot as { termDays?: number } | null;
      const dueAt =
        vendorOrder.paymentMode === DebtPaymentMode.DEPOSIT_ON_RECEIPT
          ? input.acceptedAt
          : computeVietnamDueAt(input.acceptedAt, termsSnapshot?.termDays ?? policyVersion.termDays);

      createdReceivable = await tx.receivable.create({
        data: {
          buyerId: vendorOrder.parentOrder.buyerId,
          creditorVendorId,
          creditAccountId: resolvedCreditAccountId!,
          vendorOrderId: vendorOrder.id,
          acceptanceRef: input.acceptanceRef,
          policyVersionId: policyVersion.id,
          paymentMode: vendorOrder.paymentMode,
          originalAmountVnd: arAmountVnd,
          outstandingAmountVnd: arAmountVnd,
          disputedAmountVnd: 0n,
          recognizedAt: input.acceptedAt,
          dueAt,
          originalDueAt: dueAt,
          recordStatus: DebtRecordStatus.OPEN,
        },
      });

      await this.ledger.appendEntry(tx, {
        debtType: DebtType.AR,
        receivableId: createdReceivable.id,
        entryType: DebtLedgerEntryType.AR_RECOGNIZED,
        signedAmountVnd: arAmountVnd,
        referenceType: 'DELIVERY_ACCEPTANCE',
        referenceId: input.acceptanceRef,
        idempotencyKey: `ar_rec:${vendorOrder.id}:${input.acceptanceRef}`,
        effectiveAt: input.acceptedAt,
        createdByUserId: input.actorUserId ?? null,
        reason: `Ghi nhận AR khi nghiệm thu đơn ${vendorOrder.orderNumber}`,
      });

      await this.ledger.verifyObligationLedgerConsistency(
        tx,
        DebtType.AR,
        createdReceivable.id,
      );

      await enqueueDebtOutbox(tx, 'ReceivableCreated', createdReceivable.id, {
        receivableId: createdReceivable.id,
        creditorVendorId,
        creditAccountId: resolvedCreditAccountId,
        vendorOrderId: vendorOrder.id,
        buyerId: vendorOrder.parentOrder.buyerId,
        amountVnd: arAmountVnd.toString(),
        dueAt: dueAt.toISOString(),
        paymentMode: vendorOrder.paymentMode,
      });
    }

    if (vendorOrder.creditReservations.length > 0) {
      const nextReservationStatus =
        arAmountVnd > 0n
          ? CreditReservationStatus.CONSUMED
          : CreditReservationStatus.RELEASED;

      for (const reservation of vendorOrder.creditReservations) {
        await tx.creditReservation.update({
          where: { id: reservation.id },
          data: {
            remainingAmountVnd: 0n,
            status: nextReservationStatus,
            ...(arAmountVnd > 0n
              ? { consumedAt: input.acceptedAt }
              : { releasedAt: input.acceptedAt }),
          },
        });
      }
    }

    const existingLotCount = await tx.collectionLot.count({
      where: { vendorOrderId: vendorOrder.id },
    });

    if (existingLotCount === 0 && verifiedUpfrontGoodsVnd > 0n) {
      const paymentAllocations = await tx.paymentAllocation.findMany({
        where: { vendorOrderId: vendorOrder.id },
        include: {
          payment: {
            select: { id: true, paidAt: true },
          },
        },
        orderBy: { createdAt: 'asc' },
      });

      for (const alloc of paymentAllocations) {
        if (
          alloc.payment?.paidAt &&
          alloc.merchandiseAmountVnd > 0n
        ) {
          await this.collectionLots.recordVerifiedCollectionLot(tx, {
            paymentAllocationId: alloc.id,
            paymentId: alloc.paymentId,
            vendorId: creditorVendorId,
            buyerId: vendorOrder.parentOrder.buyerId,
            vendorOrderId: vendorOrder.id,
            goodsReceivedVnd: alloc.merchandiseAmountVnd,
            receivedAt: alloc.payment.paidAt ?? input.acceptedAt,
            verifiedSourceRef: `payment:${alloc.paymentId}:alloc:${alloc.id}`,
            acceptanceRef: input.acceptanceRef,
            actorUserId: input.actorUserId ?? null,
          });
        }
      }
    }

    const vendorTermDays = this.collectionLots.readVendorPayableTermDays();
    const lotResult = await this.collectionLots.recognizePendingLotsOnAcceptance(
      tx,
      vendorOrder.id,
      input.acceptedGoodsAmountVnd,
      input.acceptedAt,
      vendorTermDays,
      input.actorUserId ?? null,
    );

    const actor = {
      type: input.actorType ?? OrderActorType.SYSTEM,
      userId: input.actorUserId ?? null,
    };

    if (refundDueVnd > 0n && lotResult.overpaidRefundVnd === 0n) {
      await recordDebtAudit(tx, {
        actor,
        action: 'OVERPAID_UPFRONT_REFUND_REQUIRED',
        objectType: 'VENDOR_ORDER',
        objectId: vendorOrder.id,
        reason: 'Tiền hàng đã thu trước vượt quá giá trị nghiệm thu thực tế',
        afterData: {
          acceptanceRef: input.acceptanceRef,
          verifiedUpfrontGoodsVnd: verifiedUpfrontGoodsVnd.toString(),
          acceptedGoodsAmountVnd: input.acceptedGoodsAmountVnd.toString(),
          refundDueVnd: refundDueVnd.toString(),
        },
      });

      await enqueueDebtOutbox(tx, 'OverpaidRefundRequired', vendorOrder.id, {
        vendorOrderId: vendorOrder.id,
        parentOrderId: vendorOrder.parentOrderId,
        buyerId: vendorOrder.parentOrder.buyerId,
        acceptanceRef: input.acceptanceRef,
        refundDueVnd: refundDueVnd.toString(),
      });
    }

    const apAmountVnd = lotResult.payables.reduce(
      (sum, p) => sum + p.originalAmountVnd,
      0n,
    );

    await recordDebtAudit(tx, {
      actor,
      action: 'DEBT_RECOGNIZED_ON_ACCEPTANCE',
      objectType: 'VENDOR_ORDER',
      objectId: vendorOrder.id,
      afterData: {
        acceptanceRef: input.acceptanceRef,
        creditorVendorId,
        creditAccountId: resolvedCreditAccountId,
        receivableId: createdReceivable?.id ?? null,
        arAmountVnd: arAmountVnd.toString(),
        payableIds: lotResult.payables.map((p) => p.id),
        apAmountVnd: apAmountVnd.toString(),
        refundDueVnd: maxBigInt(refundDueVnd, lotResult.overpaidRefundVnd).toString(),
      },
    });

    return {
      idempotent: false,
      receivable: createdReceivable,
      payable: lotResult.payables[0] ?? null,
      payables: lotResult.payables,
      arAmountVnd,
      apAmountVnd,
      refundDueVnd: maxBigInt(refundDueVnd, lotResult.overpaidRefundVnd),
    };
  }
}
