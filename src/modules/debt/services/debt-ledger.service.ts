import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import type { DebtLedgerEntry } from '../../../generated/prisma/client.js';
import {
  DebtBucket,
  DebtLedgerEntryType,
  DebtType,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import { absBigInt } from '../debt.helpers.js';

export interface AppendDebtLedgerEntryInput {
  debtType: DebtType;
  receivableId?: string | null;
  payableId?: string | null;
  entryType: DebtLedgerEntryType;
  signedAmountVnd: bigint;
  fromBucket?: DebtBucket | null;
  toBucket?: DebtBucket | null;
  movementAmountVnd?: bigint | null;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  effectiveAt: Date;
  createdByUserId?: string | null;
  reversalOfId?: string | null;
  reason?: string | null;
}

export interface LedgerConsistencyResult {
  consistent: true;
  debtType: DebtType;
  obligationId: string;
  ledgerSumVnd: bigint;
  cachedOutstandingVnd: bigint;
}

const AR_ENTRY_TYPES = new Set<DebtLedgerEntryType>([
  DebtLedgerEntryType.AR_RECOGNIZED,
  DebtLedgerEntryType.AR_PAYMENT_APPLIED,
  DebtLedgerEntryType.AR_PAYMENT_REVERSED,
  DebtLedgerEntryType.AR_ADJUSTMENT_INCREASE,
  DebtLedgerEntryType.AR_ADJUSTMENT_DECREASE,
  DebtLedgerEntryType.AR_VOIDED,
]);

const AP_ENTRY_TYPES = new Set<DebtLedgerEntryType>([
  DebtLedgerEntryType.AP_RECOGNIZED,
  DebtLedgerEntryType.AP_BUCKET_TRANSFER,
  DebtLedgerEntryType.AP_ADJUSTMENT_INCREASE,
  DebtLedgerEntryType.AP_ADJUSTMENT_DECREASE,
  DebtLedgerEntryType.AP_PAYOUT_APPLIED,
  DebtLedgerEntryType.AP_PAYOUT_REVERSED,
]);

const POSITIVE_ENTRY_TYPES = new Set<DebtLedgerEntryType>([
  DebtLedgerEntryType.AR_RECOGNIZED,
  DebtLedgerEntryType.AR_PAYMENT_REVERSED,
  DebtLedgerEntryType.AR_ADJUSTMENT_INCREASE,
  DebtLedgerEntryType.AP_RECOGNIZED,
  DebtLedgerEntryType.AP_ADJUSTMENT_INCREASE,
  DebtLedgerEntryType.AP_PAYOUT_REVERSED,
]);

const NEGATIVE_ENTRY_TYPES = new Set<DebtLedgerEntryType>([
  DebtLedgerEntryType.AR_PAYMENT_APPLIED,
  DebtLedgerEntryType.AR_ADJUSTMENT_DECREASE,
  DebtLedgerEntryType.AR_VOIDED,
  DebtLedgerEntryType.AP_ADJUSTMENT_DECREASE,
  DebtLedgerEntryType.AP_PAYOUT_APPLIED,
]);

/**
 * Dịch vụ sổ cái công nợ bất biến (append-only).
 * Mọi thay đổi số dư AR/AP hoặc chuyển bucket AP phải đi qua appendEntry.
 */
@Injectable()
export class DebtLedgerService {
  async appendEntry(
    tx: PrismaTransactionClient,
    input: AppendDebtLedgerEntryInput,
  ): Promise<DebtLedgerEntry> {
    if (!input.idempotencyKey?.trim()) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Bắt buộc phải có idempotencyKey cho bút toán sổ cái',
        HttpStatus.BAD_REQUEST,
      );
    }

    const existing = await tx.debtLedgerEntry.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      if (
        existing.debtType !== input.debtType ||
        (existing.receivableId ?? null) !== (input.receivableId ?? null) ||
        (existing.payableId ?? null) !== (input.payableId ?? null) ||
        existing.entryType !== input.entryType ||
        existing.signedAmountVnd !== input.signedAmountVnd
      ) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
          'Idempotency key sổ cái đã tồn tại với nội dung khác',
          HttpStatus.CONFLICT,
        );
      }
      return existing;
    }

    this.validateEntryInput(input);

    if (input.reversalOfId) {
      await this.validateReversalTarget(tx, input);
    }

    return tx.debtLedgerEntry.create({
      data: {
        debtType: input.debtType,
        receivableId: input.debtType === DebtType.AR ? input.receivableId! : null,
        payableId: input.debtType === DebtType.AP ? input.payableId! : null,
        entryType: input.entryType,
        signedAmountVnd: input.signedAmountVnd,
        fromBucket: input.fromBucket ?? null,
        toBucket: input.toBucket ?? null,
        movementAmountVnd: input.movementAmountVnd ?? null,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        idempotencyKey: input.idempotencyKey,
        effectiveAt: input.effectiveAt,
        createdByUserId: input.createdByUserId ?? null,
        reversalOfId: input.reversalOfId ?? null,
        reason: input.reason ?? null,
      },
    });
  }

  async verifyObligationLedgerConsistency(
    tx: PrismaTransactionClient,
    debtType: DebtType,
    obligationId: string,
  ): Promise<LedgerConsistencyResult> {
    if (debtType === DebtType.AR) {
      const receivable = await tx.receivable.findUnique({
        where: { id: obligationId },
      });
      if (!receivable) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy khoản phải thu để đối chiếu sổ cái',
          HttpStatus.NOT_FOUND,
        );
      }

      const agg = await tx.debtLedgerEntry.aggregate({
        where: { debtType: DebtType.AR, receivableId: obligationId },
        _sum: { signedAmountVnd: true },
      });
      const ledgerSumVnd = agg._sum.signedAmountVnd ?? 0n;

      if (
        receivable.outstandingAmountVnd < 0n ||
        ledgerSumVnd !== receivable.outstandingAmountVnd
      ) {
        throw new AppException(
          ErrorCode.LEDGER_MISMATCH,
          `Sổ cái AR (${ledgerSumVnd}) không khớp số dư (${receivable.outstandingAmountVnd})`,
          HttpStatus.CONFLICT,
          {
            debtType,
            obligationId,
            ledgerSumVnd: ledgerSumVnd.toString(),
            cachedOutstandingVnd: receivable.outstandingAmountVnd.toString(),
          },
        );
      }

      return {
        consistent: true,
        debtType,
        obligationId,
        ledgerSumVnd,
        cachedOutstandingVnd: receivable.outstandingAmountVnd,
      };
    }

    const payable = await tx.payable.findUnique({
      where: { id: obligationId },
    });
    if (!payable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải trả để đối chiếu sổ cái',
        HttpStatus.NOT_FOUND,
      );
    }

    const agg = await tx.debtLedgerEntry.aggregate({
      where: { debtType: DebtType.AP, payableId: obligationId },
      _sum: { signedAmountVnd: true },
    });
    const ledgerSumVnd = agg._sum.signedAmountVnd ?? 0n;
    const bucketSumVnd =
      payable.pendingAmountVnd +
      payable.heldAmountVnd +
      payable.availableAmountVnd +
      payable.finalizedUnpaidAmountVnd;

    if (
      payable.outstandingAmountVnd < 0n ||
      payable.pendingAmountVnd < 0n ||
      payable.heldAmountVnd < 0n ||
      payable.availableAmountVnd < 0n ||
      payable.finalizedUnpaidAmountVnd < 0n ||
      ledgerSumVnd !== payable.outstandingAmountVnd ||
      bucketSumVnd !== payable.outstandingAmountVnd
    ) {
      throw new AppException(
        ErrorCode.LEDGER_MISMATCH,
        `Sổ cái AP (${ledgerSumVnd}), tổng bucket (${bucketSumVnd}) và số dư (${payable.outstandingAmountVnd}) không khớp`,
        HttpStatus.CONFLICT,
        {
          debtType,
          obligationId,
          ledgerSumVnd: ledgerSumVnd.toString(),
          bucketSumVnd: bucketSumVnd.toString(),
          cachedOutstandingVnd: payable.outstandingAmountVnd.toString(),
        },
      );
    }

    return {
      consistent: true,
      debtType,
      obligationId,
      ledgerSumVnd,
      cachedOutstandingVnd: payable.outstandingAmountVnd,
    };
  }

  private validateEntryInput(input: AppendDebtLedgerEntryInput): void {
    if (input.debtType === DebtType.AR) {
      if (!input.receivableId || input.payableId) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Bút toán AR phải gắn đúng receivableId và không được có payableId',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!AR_ENTRY_TYPES.has(input.entryType)) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          `Loại bút toán ${input.entryType} không hợp lệ cho AR`,
          HttpStatus.BAD_REQUEST,
        );
      }
    } else {
      if (!input.payableId || input.receivableId) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Bút toán AP phải gắn đúng payableId và không được có receivableId',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!AP_ENTRY_TYPES.has(input.entryType)) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          `Loại bút toán ${input.entryType} không hợp lệ cho AP`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (input.entryType === DebtLedgerEntryType.AP_BUCKET_TRANSFER) {
      if (input.signedAmountVnd !== 0n) {
        throw new AppException(
          ErrorCode.LEDGER_MISMATCH,
          'Bút toán AP_BUCKET_TRANSFER bắt buộc có signedAmountVnd = 0',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!input.movementAmountVnd || input.movementAmountVnd <= 0n) {
        throw new AppException(
          ErrorCode.INVALID_AMOUNT,
          'Bút toán AP_BUCKET_TRANSFER phải có movementAmountVnd > 0',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!input.fromBucket || !input.toBucket || input.fromBucket === input.toBucket) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Bút toán AP_BUCKET_TRANSFER phải có fromBucket và toBucket khác nhau',
          HttpStatus.BAD_REQUEST,
        );
      }
      return;
    }

    if (input.signedAmountVnd === 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Bút toán thay đổi nghĩa vụ phải có signedAmountVnd khác 0',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (POSITIVE_ENTRY_TYPES.has(input.entryType) && input.signedAmountVnd <= 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        `Bút toán ${input.entryType} phải có signedAmountVnd > 0`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (NEGATIVE_ENTRY_TYPES.has(input.entryType) && input.signedAmountVnd >= 0n) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        `Bút toán ${input.entryType} phải có signedAmountVnd < 0`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private async validateReversalTarget(
    tx: PrismaTransactionClient,
    input: AppendDebtLedgerEntryInput,
  ): Promise<void> {
    const target = await tx.debtLedgerEntry.findUnique({
      where: { id: input.reversalOfId! },
    });
    if (!target) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy bút toán gốc để đảo',
        HttpStatus.NOT_FOUND,
      );
    }
    if (
      target.debtType !== input.debtType ||
      (target.receivableId ?? null) !== (input.receivableId ?? null) ||
      (target.payableId ?? null) !== (input.payableId ?? null)
    ) {
      throw new AppException(
        ErrorCode.LEDGER_MISMATCH,
        'Bút toán đảo không cùng nghĩa vụ với bút toán gốc',
        HttpStatus.CONFLICT,
      );
    }

    const existingReversals = await tx.debtLedgerEntry.findMany({
      where: { reversalOfId: target.id },
      select: { signedAmountVnd: true },
    });
    const alreadyReversed = existingReversals.reduce(
      (sum, row) => sum + absBigInt(row.signedAmountVnd),
      0n,
    );
    const originalMagnitude = absBigInt(target.signedAmountVnd);
    if (alreadyReversed + absBigInt(input.signedAmountVnd) > originalMagnitude) {
      throw new AppException(
        ErrorCode.LEDGER_MISMATCH,
        'Tổng giá trị đảo bút toán không được vượt quá giá trị bút toán gốc',
        HttpStatus.CONFLICT,
      );
    }
  }
}
