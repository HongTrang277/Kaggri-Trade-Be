import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import type { DebtHold, VendorRecovery } from '../../../generated/prisma/client.js';
import {
  DebtAdjustmentReasonCode,
  DebtAgreementStatus,
  DebtBucket,
  DebtHoldStatus,
  DebtLedgerEntryType,
  DebtRecordStatus,
  DebtResponsibility,
  DebtType,
  SettlementStatus,
  VendorRecoveryStatus,
} from '../../../generated/prisma/enums.js';
import {
  lockCreditAccounts,
  lockCreditBudget,
  lockPayables,
  lockReceivables,
} from '../../debt-core/debt-lock.js';
import { SYSTEM_DEBT_ACTOR, type DebtActor } from '../debt.decorator.js';
import {
  DEBT_TRANSACTION_OPTIONS,
  enqueueDebtOutbox,
  minBigInt,
  recordDebtAudit,
} from '../debt.helpers.js';
import type { CreateDebtAdjustmentDto, CreateDebtHoldDto } from '../dto/debt.dto.js';
import { DebtLedgerService } from './debt-ledger.service.js';

@Injectable()
export class DebtHoldAdjustmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: DebtLedgerService,
  ) {}

  async createHold(
    actorUserId: string,
    dto: CreateDebtHoldDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ): Promise<
    | DebtHold
    | {
        type: 'AR_DISPUTE';
        receivableId: string;
        disputeId: string;
        disputedAmountVnd: bigint;
        totalDisputedAmountVnd: bigint;
      }
  > {
    const heldAmount = BigInt(dto.heldAmountVnd);
    if (heldAmount <= 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Số tiền tạm giữ phải lớn hơn 0',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!dto.payableId && !dto.receivableId) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Phải cung cấp payableId hoặc receivableId để ghi nhận tạm giữ/tranh chấp',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!dto.payableId && dto.receivableId) {
      const receivableId = dto.receivableId;
      return this.prisma.$transaction(async (tx) => {
        await lockReceivables(tx, [receivableId]);

        const receivable = await tx.receivable.findUnique({
          where: { id: receivableId },
        });
        if (!receivable) {
          throw new AppException(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Không tìm thấy khoản phải thu AR',
            HttpStatus.NOT_FOUND,
          );
        }

        const availableToDispute =
          receivable.outstandingAmountVnd - receivable.disputedAmountVnd;
        if (heldAmount > availableToDispute) {
          throw new AppException(
            ErrorCode.INSUFFICIENT_COLLECTABLE,
            `Số dư AR còn lại (${availableToDispute}) không đủ để ghi nhận tranh chấp (${heldAmount})`,
            HttpStatus.CONFLICT,
          );
        }

        const updated = await tx.receivable.update({
          where: { id: receivable.id },
          data: {
            disputedAmountVnd: receivable.disputedAmountVnd + heldAmount,
            version: { increment: 1 },
          },
        });

        await recordDebtAudit(tx, {
          actor,
          action: 'AR_DISPUTED_AMOUNT_RECORDED',
          objectType: 'RECEIVABLE',
          objectId: receivable.id,
          reason: dto.reason,
          afterData: {
            disputeId: dto.disputeId,
            disputedAmountVnd: heldAmount.toString(),
            totalDisputedAmountVnd: updated.disputedAmountVnd.toString(),
          },
        });

        return {
          type: 'AR_DISPUTE' as const,
          receivableId: receivable.id,
          disputeId: dto.disputeId,
          disputedAmountVnd: heldAmount,
          totalDisputedAmountVnd: updated.disputedAmountVnd,
        };
      }, DEBT_TRANSACTION_OPTIONS);
    }

    const payableId = dto.payableId!;
    const idempotencyKey = `hold:${payableId}:${dto.disputeId}`;

    return this.prisma.$transaction(async (tx) => {
      await lockPayables(tx, [payableId]);

      const existing = await tx.debtHold.findUnique({
        where: { idempotencyKey },
      });
      if (existing) {
        if (existing.heldAmountVnd !== heldAmount) {
          throw new AppException(
            ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
            'Hold đã tồn tại cho tranh chấp này với số tiền khác',
            HttpStatus.CONFLICT,
          );
        }
        return existing;
      }

      const payable = await tx.payable.findUnique({
        where: { id: payableId },
      });
      if (!payable) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy khoản phải trả Vendor',
          HttpStatus.NOT_FOUND,
        );
      }

      const now = new Date();
      let sourceBucket: DebtBucket;
      let settlementItemId: string | null = null;
      let deltaAvailable = 0n;
      let deltaPending = 0n;
      let deltaFinalizedUnpaid = 0n;
      const transfers: Array<{ from: DebtBucket; amount: bigint; suffix: string }> = [];

      if (payable.availableAmountVnd >= heldAmount) {
        sourceBucket = DebtBucket.AVAILABLE;
        deltaAvailable = heldAmount;
        transfers.push({ from: DebtBucket.AVAILABLE, amount: heldAmount, suffix: '' });
      } else if (payable.pendingAmountVnd >= heldAmount) {
        sourceBucket = DebtBucket.PENDING;
        deltaPending = heldAmount;
        transfers.push({ from: DebtBucket.PENDING, amount: heldAmount, suffix: '' });
      } else if (payable.availableAmountVnd + payable.pendingAmountVnd >= heldAmount) {
        sourceBucket = DebtBucket.AVAILABLE;
        deltaAvailable = payable.availableAmountVnd;
        deltaPending = heldAmount - payable.availableAmountVnd;
        if (deltaAvailable > 0n) {
          transfers.push({ from: DebtBucket.AVAILABLE, amount: deltaAvailable, suffix: ':avail' });
        }
        if (deltaPending > 0n) {
          transfers.push({ from: DebtBucket.PENDING, amount: deltaPending, suffix: ':pend' });
        }
      } else if (payable.finalizedUnpaidAmountVnd >= heldAmount) {
        sourceBucket = DebtBucket.FINALIZED_UNPAID;
        deltaFinalizedUnpaid = heldAmount;
        const settlementItem = await tx.settlementItem.findFirst({
          where: {
            payableId: payable.id,
            settlement: {
              status: { in: [SettlementStatus.FINALIZED, SettlementStatus.PAID] },
            },
          },
          orderBy: { createdAt: 'desc' },
        });
        settlementItemId = settlementItem?.id ?? null;
        transfers.push({ from: DebtBucket.FINALIZED_UNPAID, amount: heldAmount, suffix: '' });
      } else {
        throw new AppException(
          ErrorCode.INSUFFICIENT_COLLECTABLE,
          `Số dư AP chưa chi không đủ để tạm giữ (${heldAmount})`,
          HttpStatus.CONFLICT,
        );
      }

      await tx.payable.update({
        where: { id: payable.id },
        data: {
          availableAmountVnd: payable.availableAmountVnd - deltaAvailable,
          pendingAmountVnd: payable.pendingAmountVnd - deltaPending,
          finalizedUnpaidAmountVnd: payable.finalizedUnpaidAmountVnd - deltaFinalizedUnpaid,
          heldAmountVnd: payable.heldAmountVnd + heldAmount,
          version: { increment: 1 },
        },
      });

      const hold = await tx.debtHold.create({
        data: {
          payableId: payable.id,
          vendorId: payable.vendorId,
          disputeId: dto.disputeId,
          heldAmountVnd: heldAmount,
          remainingAmountVnd: heldAmount,
          sourceBucket,
          settlementItemId,
          status: DebtHoldStatus.ACTIVE,
          reason: dto.reason,
          idempotencyKey,
        },
      });

      for (const transfer of transfers) {
        await this.ledger.appendEntry(tx, {
          debtType: DebtType.AP,
          payableId: payable.id,
          entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
          signedAmountVnd: 0n,
          fromBucket: transfer.from,
          toBucket: DebtBucket.HELD,
          movementAmountVnd: transfer.amount,
          referenceType: 'DEBT_HOLD',
          referenceId: hold.id,
          idempotencyKey: `hold_trf:${hold.id}${transfer.suffix}`,
          effectiveAt: now,
          createdByUserId: actorUserId,
          reason: dto.reason,
        });
      }

      await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);

      await recordDebtAudit(tx, {
        actor,
        action: 'DEBT_HOLD_CREATED',
        objectType: 'DEBT_HOLD',
        objectId: hold.id,
        reason: dto.reason,
        afterData: {
          payableId: payable.id,
          disputeId: dto.disputeId,
          heldAmountVnd: heldAmount.toString(),
          sourceBucket,
          settlementItemId,
        },
      });

      return hold;
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async applyAdjustment(
    adminUserId: string,
    dto: CreateDebtAdjustmentDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const idempotencyKey = `adj:${dto.decisionRef}:${dto.obligationType}:${dto.obligationId}`;
    const signedAmount = BigInt(dto.signedAmountVnd);
    if (signedAmount === 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Số tiền điều chỉnh không được bằng 0',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.debtAdjustment.findUnique({
        where: { idempotencyKey },
        include: { vendorRecovery: true },
      });
      if (existing) {
        const existingTargetId =
          existing.obligationType === DebtType.AR ? existing.receivableId : existing.payableId;
        if (
          existing.obligationType !== dto.obligationType ||
          existingTargetId !== dto.obligationId ||
          existing.signedAmountVnd !== signedAmount
        ) {
          throw new AppException(
            ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
            'Hồ sơ điều chỉnh cho decisionRef này đã tồn tại với nội dung khác',
            HttpStatus.CONFLICT,
          );
        }
        return {
          idempotent: true,
          adjustment: existing,
          arReductionVnd: 0n,
          apReductionVnd: 0n,
          refundDueVnd: 0n,
          recovery: existing.vendorRecovery ?? null,
        };
      }

      const g3Explicit = dto.decisionRef.startsWith('G3:');
      const refCandidate = g3Explicit ? dto.decisionRef.slice(3).trim() : dto.decisionRef.trim();
      const isUuidRef =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(refCandidate);

      if ((g3Explicit || isUuidRef) && tx.debtAgreement?.findFirst) {
        const agreement = isUuidRef
          ? await tx.debtAgreement.findFirst({
              where: { OR: [{ id: refCandidate }, { documentId: refCandidate }] },
            })
          : null;

        if (g3Explicit && !agreement) {
          throw new AppException(
            ErrorCode.AGREEMENT_NOT_FOUND,
            'Không tìm thấy biên bản thỏa thuận G3 cho decisionRef này',
            HttpStatus.NOT_FOUND,
          );
        }

        if (agreement && agreement.status !== DebtAgreementStatus.EFFECTIVE) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            `Biên bản G3 đang ở trạng thái ${agreement.status}, chưa verified/effective để ghi nhận điều chỉnh`,
            HttpStatus.CONFLICT,
          );
        }
      }

      if (dto.obligationType === DebtType.AR) {
        return this.applyArAdjustment(tx, adminUserId, dto, idempotencyKey, signedAmount, actor);
      }
      return this.applyApAdjustment(tx, adminUserId, dto, idempotencyKey, signedAmount, actor);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  private async applyArAdjustment(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    adminUserId: string,
    dto: CreateDebtAdjustmentDto,
    idempotencyKey: string,
    signedAmount: bigint,
    actor: DebtActor,
  ) {
    const preReceivable = await tx.receivable.findUnique({
      where: { id: dto.obligationId },
      select: { id: true, buyerId: true, creditorVendorId: true },
    });
    if (!preReceivable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải thu AR',
        HttpStatus.NOT_FOUND,
      );
    }

    const creditAccount = await tx.creditAccount.findUnique({
      where: {
        buyerId_vendorId: {
          buyerId: preReceivable.buyerId,
          vendorId: preReceivable.creditorVendorId,
        },
      },
      select: { id: true },
    });

    await lockCreditBudget(tx);
    if (creditAccount) {
      await lockCreditAccounts(tx, [creditAccount.id]);
    }
    await lockReceivables(tx, [dto.obligationId]);

    const receivable = await tx.receivable.findUniqueOrThrow({
      where: { id: dto.obligationId },
    });

    if (receivable.version !== dto.version) {
      throw new AppException(
        ErrorCode.STALE_VERSION,
        'Phiên bản khoản phải thu đã thay đổi, vui lòng tải lại',
        HttpStatus.CONFLICT,
      );
    }

    const now = new Date();
    let arReductionVnd = 0n;
    let refundDueVnd = 0n;

    if (signedAmount < 0n) {
      const decreaseRequested = -signedAmount;
      arReductionVnd = minBigInt(decreaseRequested, receivable.outstandingAmountVnd);
      refundDueVnd = decreaseRequested - arReductionVnd;

      const newOutstanding = receivable.outstandingAmountVnd - arReductionVnd;
      await tx.receivable.update({
        where: { id: receivable.id },
        data: {
          outstandingAmountVnd: newOutstanding,
          recordStatus:
            newOutstanding === 0n ? DebtRecordStatus.CLOSED : receivable.recordStatus,
          version: { increment: 1 },
        },
      });

      if (arReductionVnd > 0n) {
        await this.ledger.appendEntry(tx, {
          debtType: DebtType.AR,
          receivableId: receivable.id,
          entryType: DebtLedgerEntryType.AR_ADJUSTMENT_DECREASE,
          signedAmountVnd: -arReductionVnd,
          referenceType: 'DEBT_ADJUSTMENT',
          referenceId: dto.decisionRef,
          idempotencyKey: `${idempotencyKey}:ledger`,
          effectiveAt: now,
          createdByUserId: adminUserId,
          reason: dto.reason,
        });
      }
    } else {
      await tx.receivable.update({
        where: { id: receivable.id },
        data: {
          outstandingAmountVnd: receivable.outstandingAmountVnd + signedAmount,
          recordStatus: DebtRecordStatus.OPEN,
          version: { increment: 1 },
        },
      });

      await this.ledger.appendEntry(tx, {
        debtType: DebtType.AR,
        receivableId: receivable.id,
        entryType: DebtLedgerEntryType.AR_ADJUSTMENT_INCREASE,
        signedAmountVnd: signedAmount,
        referenceType: 'DEBT_ADJUSTMENT',
        referenceId: dto.decisionRef,
        idempotencyKey: `${idempotencyKey}:ledger`,
        effectiveAt: now,
        createdByUserId: adminUserId,
        reason: dto.reason,
      });
    }

    await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AR, receivable.id);

    const adjustment = await tx.debtAdjustment.create({
      data: {
        obligationType: DebtType.AR,
        receivableId: receivable.id,
        decisionRef: dto.decisionRef,
        reasonCode: dto.reasonCode,
        signedAmountVnd: signedAmount,
        responsibility: dto.responsibility,
        reason: dto.reason,
        approvedByUserId: adminUserId,
        appliedAt: now,
        idempotencyKey,
      },
    });

    if (refundDueVnd > 0n && dto.createRefundIfOverpaid !== false) {
      await enqueueDebtOutbox(tx, 'OverpaidRefundRequired', receivable.id, {
        receivableId: receivable.id,
        vendorOrderId: receivable.vendorOrderId,
        buyerId: receivable.buyerId,
        decisionRef: dto.decisionRef,
        adjustmentId: adjustment.id,
        refundDueVnd: refundDueVnd.toString(),
      });
    }

    await recordDebtAudit(tx, {
      actor,
      action: 'AR_ADJUSTMENT_APPLIED',
      objectType: 'DEBT_ADJUSTMENT',
      objectId: adjustment.id,
      reason: dto.reason,
      afterData: {
        receivableId: receivable.id,
        signedAmountVnd: signedAmount.toString(),
        arReductionVnd: arReductionVnd.toString(),
        refundDueVnd: refundDueVnd.toString(),
      },
    });

    return {
      idempotent: false,
      adjustment,
      arReductionVnd,
      apReductionVnd: 0n,
      refundDueVnd,
      recovery: null,
    };
  }

  private async applyApAdjustment(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    adminUserId: string,
    dto: CreateDebtAdjustmentDto,
    idempotencyKey: string,
    signedAmount: bigint,
    actor: DebtActor,
  ) {
    await lockPayables(tx, [dto.obligationId]);

    const payable = await tx.payable.findUnique({
      where: { id: dto.obligationId },
    });
    if (!payable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải trả AP',
        HttpStatus.NOT_FOUND,
      );
    }

    if (payable.version !== dto.version) {
      throw new AppException(
        ErrorCode.STALE_VERSION,
        'Phiên bản khoản phải trả đã thay đổi, vui lòng tải lại',
        HttpStatus.CONFLICT,
      );
    }

    let hold: DebtHold | null = null;
    if (dto.holdId) {
      hold = await tx.debtHold.findUnique({ where: { id: dto.holdId } });
      if (!hold || hold.payableId !== payable.id) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy khoản tạm giữ tương ứng với AP này',
          HttpStatus.NOT_FOUND,
        );
      }
      if (
        hold.status !== DebtHoldStatus.ACTIVE &&
        hold.status !== DebtHoldStatus.PARTIALLY_RELEASED
      ) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Khoản tạm giữ đang ở trạng thái ${hold.status}, không thể xử lý`,
          HttpStatus.CONFLICT,
        );
      }
    }

    const now = new Date();
    let apReductionVnd = 0n;
    let recovery: VendorRecovery | null = null;

    if (signedAmount > 0n) {
      await tx.payable.update({
        where: { id: payable.id },
        data: {
          availableAmountVnd: payable.availableAmountVnd + signedAmount,
          outstandingAmountVnd: payable.outstandingAmountVnd + signedAmount,
          version: { increment: 1 },
        },
      });

      await this.ledger.appendEntry(tx, {
        debtType: DebtType.AP,
        payableId: payable.id,
        entryType: DebtLedgerEntryType.AP_ADJUSTMENT_INCREASE,
        signedAmountVnd: signedAmount,
        toBucket: DebtBucket.AVAILABLE,
        movementAmountVnd: signedAmount,
        referenceType: 'DEBT_ADJUSTMENT',
        referenceId: dto.decisionRef,
        idempotencyKey: `${idempotencyKey}:ledger`,
        effectiveAt: now,
        createdByUserId: adminUserId,
        reason: dto.reason,
      });
    } else if (dto.responsibility !== DebtResponsibility.VENDOR) {
      // Lỗi thuộc CARRIER / KAGGRI / khác: không giảm AP Vendor; giải tỏa hold nếu có
      if (hold && hold.remainingAmountVnd > 0n) {
        const releaseAmount = minBigInt(hold.remainingAmountVnd, payable.heldAmountVnd);
        const returnBucket =
          hold.sourceBucket === DebtBucket.FINALIZED_UNPAID
            ? DebtBucket.FINALIZED_UNPAID
            : DebtBucket.AVAILABLE;

        if (releaseAmount > 0n) {
          await tx.payable.update({
            where: { id: payable.id },
            data: {
              heldAmountVnd: payable.heldAmountVnd - releaseAmount,
              ...(returnBucket === DebtBucket.FINALIZED_UNPAID
                ? { finalizedUnpaidAmountVnd: payable.finalizedUnpaidAmountVnd + releaseAmount }
                : { availableAmountVnd: payable.availableAmountVnd + releaseAmount }),
              version: { increment: 1 },
            },
          });

          await this.ledger.appendEntry(tx, {
            debtType: DebtType.AP,
            payableId: payable.id,
            entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
            signedAmountVnd: 0n,
            fromBucket: DebtBucket.HELD,
            toBucket: returnBucket,
            movementAmountVnd: releaseAmount,
            referenceType: 'DEBT_HOLD_RELEASE',
            referenceId: dto.decisionRef,
            idempotencyKey: `${idempotencyKey}:hold_release`,
            effectiveAt: now,
            createdByUserId: adminUserId,
            reason: dto.reason,
          });
        }

        await tx.debtHold.update({
          where: { id: hold.id },
          data: {
            remainingAmountVnd: 0n,
            status: DebtHoldStatus.RELEASED,
            resolutionRef: dto.decisionRef,
          },
        });
      }
    } else {
      // Trách nhiệm thuộc VENDOR và giảm tiền (signedAmount < 0)
      const decreaseRequested = -signedAmount;
      const reducible = payable.heldAmountVnd + payable.availableAmountVnd;
      apReductionVnd = minBigInt(decreaseRequested, reducible);
      const excessRecovery = decreaseRequested - apReductionVnd;

      let remainingReduction = apReductionVnd;
      let nextHeld = payable.heldAmountVnd;
      let nextAvailable = payable.availableAmountVnd;
      let nextFinalizedUnpaid = payable.finalizedUnpaidAmountVnd;

      if (hold && hold.remainingAmountVnd > 0n) {
        const takeFromHold = minBigInt(
          remainingReduction,
          minBigInt(hold.remainingAmountVnd, nextHeld),
        );
        nextHeld -= takeFromHold;
        remainingReduction -= takeFromHold;

        const excessHold = minBigInt(hold.remainingAmountVnd - takeFromHold, nextHeld);
        if (excessHold > 0n) {
          const returnBucket =
            hold.sourceBucket === DebtBucket.FINALIZED_UNPAID
              ? DebtBucket.FINALIZED_UNPAID
              : DebtBucket.AVAILABLE;
          nextHeld -= excessHold;
          if (returnBucket === DebtBucket.FINALIZED_UNPAID) {
            nextFinalizedUnpaid += excessHold;
          } else {
            nextAvailable += excessHold;
          }

          await this.ledger.appendEntry(tx, {
            debtType: DebtType.AP,
            payableId: payable.id,
            entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
            signedAmountVnd: 0n,
            fromBucket: DebtBucket.HELD,
            toBucket: returnBucket,
            movementAmountVnd: excessHold,
            referenceType: 'DEBT_HOLD_RELEASE',
            referenceId: dto.decisionRef,
            idempotencyKey: `${idempotencyKey}:hold_excess_release`,
            effectiveAt: now,
            createdByUserId: adminUserId,
            reason: 'Giải tỏa phần tạm giữ dư sau khi áp dụng điều chỉnh',
          });
        }

        await tx.debtHold.update({
          where: { id: hold.id },
          data: {
            remainingAmountVnd: 0n,
            status:
              takeFromHold > 0n
                ? DebtHoldStatus.APPLIED_TO_ADJUSTMENT
                : DebtHoldStatus.RELEASED,
            resolutionRef: dto.decisionRef,
          },
        });
      } else if (remainingReduction > 0n && nextHeld > 0n) {
        const takeHeld = minBigInt(remainingReduction, nextHeld);
        nextHeld -= takeHeld;
        remainingReduction -= takeHeld;
      }

      if (remainingReduction > 0n) {
        const takeAvailable = minBigInt(remainingReduction, nextAvailable);
        nextAvailable -= takeAvailable;
        remainingReduction -= takeAvailable;
      }

      await tx.payable.update({
        where: { id: payable.id },
        data: {
          heldAmountVnd: nextHeld,
          availableAmountVnd: nextAvailable,
          finalizedUnpaidAmountVnd: nextFinalizedUnpaid,
          outstandingAmountVnd: payable.outstandingAmountVnd - apReductionVnd,
          version: { increment: 1 },
        },
      });

      if (apReductionVnd > 0n) {
        await this.ledger.appendEntry(tx, {
          debtType: DebtType.AP,
          payableId: payable.id,
          entryType: DebtLedgerEntryType.AP_ADJUSTMENT_DECREASE,
          signedAmountVnd: -apReductionVnd,
          fromBucket: DebtBucket.HELD,
          movementAmountVnd: apReductionVnd,
          referenceType: 'DEBT_ADJUSTMENT',
          referenceId: dto.decisionRef,
          idempotencyKey: `${idempotencyKey}:ledger`,
          effectiveAt: now,
          createdByUserId: adminUserId,
          reason: dto.reason,
        });
      }

      await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);

      const adjustment = await tx.debtAdjustment.create({
        data: {
          obligationType: DebtType.AP,
          payableId: payable.id,
          decisionRef: dto.decisionRef,
          reasonCode: dto.reasonCode,
          signedAmountVnd: signedAmount,
          responsibility: dto.responsibility,
          reason: dto.reason,
          approvedByUserId: adminUserId,
          appliedAt: now,
          idempotencyKey,
        },
      });

      if (excessRecovery > 0n) {
        recovery = await tx.vendorRecovery.create({
          data: {
            vendorId: payable.vendorId,
            sourceAdjustmentId: adjustment.id,
            originalAmountVnd: excessRecovery,
            outstandingAmountVnd: excessRecovery,
            status: VendorRecoveryStatus.OPEN,
          },
        });
      }

      await recordDebtAudit(tx, {
        actor,
        action: 'AP_ADJUSTMENT_APPLIED',
        objectType: 'DEBT_ADJUSTMENT',
        objectId: adjustment.id,
        reason: dto.reason,
        afterData: {
          payableId: payable.id,
          responsibility: dto.responsibility,
          apReductionVnd: apReductionVnd.toString(),
          excessRecoveryVnd: excessRecovery.toString(),
          recoveryId: recovery?.id ?? null,
        },
      });

      return {
        idempotent: false,
        adjustment,
        arReductionVnd: 0n,
        apReductionVnd,
        refundDueVnd: 0n,
        recovery,
      };
    }

    await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);

    const adjustment = await tx.debtAdjustment.create({
      data: {
        obligationType: DebtType.AP,
        payableId: payable.id,
        decisionRef: dto.decisionRef,
        reasonCode: dto.reasonCode,
        signedAmountVnd: signedAmount,
        responsibility: dto.responsibility,
        reason: dto.reason,
        approvedByUserId: adminUserId,
        appliedAt: now,
        idempotencyKey,
      },
    });

    await recordDebtAudit(tx, {
      actor,
      action: 'AP_ADJUSTMENT_APPLIED',
      objectType: 'DEBT_ADJUSTMENT',
      objectId: adjustment.id,
      reason: dto.reason,
      afterData: {
        payableId: payable.id,
        responsibility: dto.responsibility,
        signedAmountVnd: signedAmount.toString(),
        apReductionVnd: apReductionVnd.toString(),
      },
    });

    return {
      idempotent: false,
      adjustment,
      arReductionVnd: 0n,
      apReductionVnd,
      refundDueVnd: 0n,
      recovery,
    };
  }
}
