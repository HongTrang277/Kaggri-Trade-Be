import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import type {
  DebtAgreement,
  Prisma,
  Settlement,
  VendorBankAccount,
  VendorPayout,
} from '../../../generated/prisma/client.js';
import {
  DebtAgreementStatus,
  DebtAllocationStatus,
  DebtBucket,
  DebtHoldStatus,
  DebtLedgerEntryType,
  DebtType,
  PayoutStatus,
  SettlementStatus,
} from '../../../generated/prisma/enums.js';
import { lockPayables, lockSettlement } from '../../debt-core/debt-lock.js';
import { SYSTEM_DEBT_ACTOR, type DebtActor } from '../debt.decorator.js';
import {
  DEBT_TRANSACTION_OPTIONS,
  enqueueDebtOutbox,
  maskBankAccountNumber,
  maxBigInt,
  minBigInt,
  normalizePagination,
  parseDateRange,
  recordDebtAudit,
  sha256Hex,
} from '../debt.helpers.js';
import type {
  CreateDebtAgreementDto,
  CreateSettlementDto,
  CreateVendorBankAccountDto,
  InitiatePayoutDto,
  PayoutQueryDto,
  SettlementQueryDto,
  VendorDisputeSettlementDto,
} from '../dto/debt.dto.js';
import { DebtLedgerService } from './debt-ledger.service.js';

@Injectable()
export class DebtSettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: DebtLedgerService,
  ) {}

  async listVendorBankAccounts(vendorUserId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const accounts = await this.prisma.vendorBankAccount.findMany({
      where: { vendorId: vendor.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return accounts.map((a) => this.mapBankAccount(a));
  }

  async createVendorBankAccount(
    vendorUserId: string,
    dto: CreateVendorBankAccountDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const { maskedAccountNumber, accountLast4 } = maskBankAccountNumber(dto.accountNumber);

    const created = await this.prisma.$transaction(async (tx) => {
      const existingCount = await tx.vendorBankAccount.count({
        where: { vendorId: vendor.id },
      });
      const shouldBeDefault = dto.isDefault ?? existingCount === 0;
      if (shouldBeDefault) {
        await tx.vendorBankAccount.updateMany({
          where: { vendorId: vendor.id, isDefault: true },
          data: { isDefault: false },
        });
      }

      const bankAccount = await tx.vendorBankAccount.create({
        data: {
          vendorId: vendor.id,
          bankName: dto.bankName.trim(),
          accountHolder: dto.accountHolder.trim(),
          maskedAccountNumber,
          accountLast4,
          isDefault: shouldBeDefault,
        },
      });

      await recordDebtAudit(tx, {
        actor,
        action: 'VENDOR_BANK_ACCOUNT_CREATED',
        objectType: 'VENDOR_BANK_ACCOUNT',
        objectId: bankAccount.id,
        afterData: {
          vendorId: vendor.id,
          bankName: bankAccount.bankName,
          maskedAccountNumber: bankAccount.maskedAccountNumber,
          accountLast4: bankAccount.accountLast4,
          isDefault: bankAccount.isDefault,
        },
      });

      return bankAccount;
    }, DEBT_TRANSACTION_OPTIONS);

    return this.mapBankAccount(created);
  }

  async createSettlement(
    adminUserId: string,
    dto: CreateSettlementDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const periodStart = new Date(`${dto.periodStart}T00:00:00.000Z`);
    const periodEnd = new Date(`${dto.periodEnd}T00:00:00.000Z`);
    if (
      Number.isNaN(periodStart.getTime()) ||
      Number.isNaN(periodEnd.getTime()) ||
      periodEnd < periodStart
    ) {
      throw new AppException(
        ErrorCode.INVALID_DUE_DATE,
        'periodEnd phải lớn hơn hoặc bằng periodStart',
        HttpStatus.BAD_REQUEST,
      );
    }

    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id: dto.vendorId },
      select: { id: true },
    });
    if (!vendor) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy hồ sơ nhà cung cấp',
        HttpStatus.NOT_FOUND,
      );
    }

    const duplicate = await this.prisma.settlement.findFirst({
      where: {
        vendorId: dto.vendorId,
        periodStart,
        periodEnd,
        parentSettlementId: null,
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new AppException(
        ErrorCode.CONFLICT,
        'Đã tồn tại bảng kê chính cho kỳ đối soát này',
        HttpStatus.CONFLICT,
      );
    }

    const settlement = await this.prisma.$transaction(async (tx) => {
      const created = await tx.settlement.create({
        data: {
          vendorId: dto.vendorId,
          periodStart,
          periodEnd,
          status: SettlementStatus.DRAFT,
          netPayableVnd: 0n,
          revision: 1,
        },
        include: { items: true, payouts: true, debtAgreements: true },
      });

      await recordDebtAudit(tx, {
        actor: actor.userId ? actor : { ...actor, userId: adminUserId },
        action: 'SETTLEMENT_CREATED',
        objectType: 'SETTLEMENT',
        objectId: created.id,
        afterData: {
          vendorId: dto.vendorId,
          periodStart: dto.periodStart,
          periodEnd: dto.periodEnd,
        },
      });

      return created;
    }, DEBT_TRANSACTION_OPTIONS);

    return this.mapSettlementSummary(settlement);
  }

  async calculateSettlement(
    adminUserId: string,
    settlementId: string,
    revision: number,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const pre = await tx.settlement.findUnique({
        where: { id: settlementId },
        select: { id: true, vendorId: true, periodEnd: true },
      });
      if (!pre) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy bảng kê đối soát',
          HttpStatus.NOT_FOUND,
        );
      }

      const periodEndCutoff = new Date(
        pre.periodEnd.getTime() + 24 * 60 * 60 * 1000 - 1,
      );
      const candidatePayables = await tx.payable.findMany({
        where: {
          vendorId: pre.vendorId,
          availableAmountVnd: { gt: 0n },
          OR: [
            { recognizedAt: { lte: periodEndCutoff } },
            { dueAt: { lte: periodEndCutoff } },
          ],
        },
        select: { id: true },
        orderBy: { id: 'asc' },
      });

      if (candidatePayables.length > 0) {
        await lockPayables(
          tx,
          candidatePayables.map((p) => p.id),
        );
      }
      await lockSettlement(tx, settlementId);

      const settlement = await tx.settlement.findUniqueOrThrow({
        where: { id: settlementId },
      });

      if (
        settlement.status === SettlementStatus.FINALIZED ||
        settlement.status === SettlementStatus.PAID ||
        settlement.status === SettlementStatus.RECONCILED
      ) {
        throw new AppException(
          ErrorCode.SETTLEMENT_ALREADY_FINALIZED,
          'Bảng kê đã chốt, không thể tính toán lại',
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.revision !== revision) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Revision bảng kê đã thay đổi, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const payables = await tx.payable.findMany({
        where: {
          id: { in: candidatePayables.map((payable) => payable.id) },
          vendorId: settlement.vendorId,
          availableAmountVnd: { gt: 0n },
          OR: [
            { recognizedAt: { lte: periodEndCutoff } },
            { dueAt: { lte: periodEndCutoff } },
          ],
        },
        include: { collectionLot: { select: { status: true } } },
        orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'asc' }, { id: 'asc' }],
      });

      await tx.settlementItem.deleteMany({ where: { settlementId: settlement.id } });

      let netPayableVnd = 0n;
      for (const payable of payables) {
        if (payable.collectionLot?.status === 'REVERSED') continue;
        netPayableVnd += payable.availableAmountVnd;
        await tx.settlementItem.create({
          data: {
            settlementId: settlement.id,
            payableId: payable.id,
            amountVnd: payable.availableAmountVnd,
            reservedAmountVnd: 0n,
            snapshotData: {
              vendorOrderId: payable.vendorOrderId,
              acceptanceRef: payable.acceptanceRef,
              contractVersionId: payable.contractVersionId,
              basisAmountVnd: payable.basisAmountVnd.toString(),
              availableAmountVnd: payable.availableAmountVnd.toString(),
              dueAt: payable.dueAt.toISOString(),
            },
          },
        });
      }

      const updated = await tx.settlement.update({
        where: { id: settlement.id },
        data: {
          status: SettlementStatus.UNDER_REVIEW,
          netPayableVnd,
          revision: settlement.revision + 1,
          vendorConfirmedRevision: null,
          vendorDisputeReason: null,
        },
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: true,
          debtAgreements: true,
        },
      });

      await recordDebtAudit(tx, {
        actor: actor.userId ? actor : { ...actor, userId: adminUserId },
        action: 'SETTLEMENT_CALCULATED',
        objectType: 'SETTLEMENT',
        objectId: settlement.id,
        afterData: {
          revision: updated.revision,
          netPayableVnd: netPayableVnd.toString(),
          itemCount: updated.items.length,
        },
      });

      return this.mapSettlementDetail(updated);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async vendorConfirmSettlement(
    vendorUserId: string,
    settlementId: string,
    revision: number,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const vendor = await this.requireVendorByUserId(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await lockSettlement(tx, settlementId);

      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId },
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: true,
          debtAgreements: true,
        },
      });
      if (!settlement) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy bảng kê đối soát',
          HttpStatus.NOT_FOUND,
        );
      }
      if (settlement.vendorId !== vendor.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền xác nhận bảng kê của nhà cung cấp khác',
          HttpStatus.FORBIDDEN,
        );
      }
      if (
        settlement.status === SettlementStatus.FINALIZED ||
        settlement.status === SettlementStatus.PAID ||
        settlement.status === SettlementStatus.RECONCILED
      ) {
        throw new AppException(
          ErrorCode.SETTLEMENT_ALREADY_FINALIZED,
          'Bảng kê đã chốt, không thể xác nhận lại',
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.status !== SettlementStatus.UNDER_REVIEW) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Bảng kê đang ở trạng thái ${settlement.status}, chưa sẵn sàng để Vendor xác nhận`,
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.revision !== revision) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Revision bảng kê đã thay đổi, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const updated = await tx.settlement.update({
        where: { id: settlement.id },
        data: {
          vendorConfirmedRevision: revision,
          vendorDisputeReason: null,
        },
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: true,
          debtAgreements: true,
        },
      });

      await recordDebtAudit(tx, {
        actor,
        action: 'SETTLEMENT_VENDOR_CONFIRMED',
        objectType: 'SETTLEMENT',
        objectId: settlement.id,
        afterData: { revision },
      });

      return this.mapSettlementDetail(updated);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async vendorDisputeSettlement(
    vendorUserId: string,
    settlementId: string,
    dto: VendorDisputeSettlementDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const vendor = await this.requireVendorByUserId(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      await lockSettlement(tx, settlementId);

      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId },
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: true,
          debtAgreements: true,
        },
      });
      if (!settlement) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy bảng kê đối soát',
          HttpStatus.NOT_FOUND,
        );
      }
      if (settlement.vendorId !== vendor.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền phản hồi bảng kê của nhà cung cấp khác',
          HttpStatus.FORBIDDEN,
        );
      }
      if (
        settlement.status === SettlementStatus.FINALIZED ||
        settlement.status === SettlementStatus.PAID ||
        settlement.status === SettlementStatus.RECONCILED
      ) {
        throw new AppException(
          ErrorCode.SETTLEMENT_ALREADY_FINALIZED,
          'Bảng kê đã chốt, vui lòng gửi hồ sơ điều chỉnh thay vì sửa bảng kê',
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.status !== SettlementStatus.UNDER_REVIEW) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Bảng kê đang ở trạng thái ${settlement.status}, không thể phản hồi`,
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.revision !== dto.revision) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Revision bảng kê đã thay đổi, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      if (dto.itemIds?.length) {
        const validIds = new Set(settlement.items.map((item) => item.id));
        if (dto.itemIds.some((id) => !validIds.has(id))) {
          throw new AppException(
            ErrorCode.VALIDATION_ERROR,
            'Có itemId không thuộc bảng kê này',
            HttpStatus.BAD_REQUEST,
          );
        }
      }

      const updated = await tx.settlement.update({
        where: { id: settlement.id },
        data: {
          vendorConfirmedRevision: null,
          vendorDisputeReason: dto.reason,
        },
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: true,
          debtAgreements: true,
        },
      });

      await recordDebtAudit(tx, {
        actor,
        action: 'SETTLEMENT_VENDOR_DISPUTED',
        objectType: 'SETTLEMENT',
        objectId: settlement.id,
        reason: dto.reason,
        afterData: {
          revision: dto.revision,
          itemIds: dto.itemIds ?? [],
        },
      });

      return this.mapSettlementDetail(updated);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async finalizeSettlement(
    adminUserId: string,
    settlementId: string,
    revision: number,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const pre = await tx.settlement.findUnique({
        where: { id: settlementId },
        include: { items: { select: { id: true, payableId: true } } },
      });
      if (!pre) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy bảng kê đối soát',
          HttpStatus.NOT_FOUND,
        );
      }

      const payableIds = Array.from(new Set(pre.items.map((i) => i.payableId))).sort();
      if (payableIds.length > 0) {
        await lockPayables(tx, payableIds);
      }
      await lockSettlement(tx, settlementId);

      const settlement = await tx.settlement.findUniqueOrThrow({
        where: { id: settlementId },
        include: { items: { orderBy: { id: 'asc' } } },
      });

      if (
        settlement.status === SettlementStatus.FINALIZED ||
        settlement.status === SettlementStatus.PAID ||
        settlement.status === SettlementStatus.RECONCILED
      ) {
        throw new AppException(
          ErrorCode.SETTLEMENT_ALREADY_FINALIZED,
          'Bảng kê đã được chốt trước đó',
          HttpStatus.CONFLICT,
        );
      }
      if (
        settlement.status !== SettlementStatus.CALCULATED &&
        settlement.status !== SettlementStatus.UNDER_REVIEW
      ) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Không thể chốt bảng kê ở trạng thái ${settlement.status}`,
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.revision !== revision) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Revision bảng kê đã thay đổi, vui lòng tính lại trước khi chốt',
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.items.length === 0 || settlement.netPayableVnd <= 0n) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          'Bảng kê không có khoản phải trả hợp lệ để chốt',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      let recalculatedTotal = 0n;

      for (const item of settlement.items) {
        const payable = await tx.payable.findUniqueOrThrow({
          where: { id: item.payableId },
          include: { collectionLot: { select: { status: true } } },
        });

        await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);

        if (payable.collectionLot?.status === 'REVERSED' || payable.availableAmountVnd < item.amountVnd) {
          throw new AppException(
            ErrorCode.SETTLEMENT_HOLD_CHANGED,
            `Số dư khả dụng của AP ${payable.id} (${payable.availableAmountVnd}) không đủ cho dòng bảng kê (${item.amountVnd}), có thể do phát sinh tạm giữ mới`,
            HttpStatus.CONFLICT,
          );
        }

        await tx.payable.update({
          where: { id: payable.id },
          data: {
            availableAmountVnd: payable.availableAmountVnd - item.amountVnd,
            finalizedUnpaidAmountVnd: payable.finalizedUnpaidAmountVnd + item.amountVnd,
            version: { increment: 1 },
          },
        });

        const entry = await this.ledger.appendEntry(tx, {
          debtType: DebtType.AP,
          payableId: payable.id,
          entryType: DebtLedgerEntryType.AP_BUCKET_TRANSFER,
          signedAmountVnd: 0n,
          fromBucket: DebtBucket.AVAILABLE,
          toBucket: DebtBucket.FINALIZED_UNPAID,
          movementAmountVnd: item.amountVnd,
          referenceType: 'SETTLEMENT',
          referenceId: settlement.id,
          idempotencyKey: `settle_fin:${settlement.id}:${item.id}`,
          effectiveAt: now,
          createdByUserId: adminUserId,
          reason: `Chốt bảng kê đối soát kỳ ${settlement.periodStart.toISOString().slice(0, 10)}..${settlement.periodEnd.toISOString().slice(0, 10)}`,
        });

        await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);

        await tx.settlementItem.update({
          where: { id: item.id },
          data: {
            reservedAmountVnd: item.amountVnd,
            sourceEntryId: entry.id,
          },
        });

        recalculatedTotal += item.amountVnd;
      }

      if (recalculatedTotal !== settlement.netPayableVnd) {
        throw new AppException(
          ErrorCode.LEDGER_MISMATCH,
          'Tổng dòng bảng kê không khớp netPayableVnd',
          HttpStatus.CONFLICT,
        );
      }

      const snapshotHash = sha256Hex({
        settlementId: settlement.id,
        vendorId: settlement.vendorId,
        revision: settlement.revision,
        netPayableVnd: settlement.netPayableVnd.toString(),
        items: settlement.items.map((i) => ({
          id: i.id,
          payableId: i.payableId,
          amountVnd: i.amountVnd.toString(),
        })),
      });

      const finalized = await tx.settlement.update({
        where: { id: settlement.id },
        data: {
          status: SettlementStatus.FINALIZED,
          finalizedAt: now,
          finalizedByUserId: adminUserId,
          snapshotHash,
        },
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: true,
          debtAgreements: true,
        },
      });

      await recordDebtAudit(tx, {
        actor: actor.userId ? actor : { ...actor, userId: adminUserId },
        action: 'SETTLEMENT_FINALIZED',
        objectType: 'SETTLEMENT',
        objectId: settlement.id,
        afterData: {
          revision: finalized.revision,
          netPayableVnd: finalized.netPayableVnd.toString(),
          snapshotHash,
        },
      });

      await enqueueDebtOutbox(tx, 'SettlementFinalized', settlement.id, {
        settlementId: settlement.id,
        vendorId: settlement.vendorId,
        revision: finalized.revision,
        itemRefs: finalized.items.map((i) => i.id),
        snapshotHash,
      });

      return this.mapSettlementDetail(finalized);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async initiatePayout(
    adminUserId: string,
    settlementId: string,
    idempotencyKey: string | undefined,
    dto: InitiatePayoutDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    if (!idempotencyKey?.trim()) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Header Idempotency-Key là bắt buộc khi lập lệnh chi trả',
        HttpStatus.BAD_REQUEST,
      );
    }
    const cleanKey = idempotencyKey.trim();

    const existingOutside = await this.prisma.vendorPayout.findUnique({
      where: { idempotencyKey: cleanKey },
      include: { bankAccountSnapshot: true, allocations: true },
    });
    if (existingOutside) {
      if (
        existingOutside.settlementId !== settlementId ||
        (dto.amountVnd !== undefined && BigInt(dto.amountVnd) !== existingOutside.amountVnd)
      ) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
          'Idempotency-Key đã được dùng cho lệnh chi trả khác',
          HttpStatus.CONFLICT,
        );
      }
      return this.mapPayout(existingOutside);
    }

    return this.prisma.$transaction(async (tx) => {
      const pre = await tx.settlement.findUnique({
        where: { id: settlementId },
        include: { items: { select: { id: true, payableId: true } } },
      });
      if (!pre) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy bảng kê đối soát',
          HttpStatus.NOT_FOUND,
        );
      }

      const payableIds = Array.from(new Set(pre.items.map((i) => i.payableId))).sort();
      if (payableIds.length > 0) {
        await lockPayables(tx, payableIds);
      }
      await lockSettlement(tx, settlementId);

      const existing = await tx.vendorPayout.findUnique({
        where: { idempotencyKey: cleanKey },
        include: { bankAccountSnapshot: true, allocations: true },
      });
      if (existing) {
        if (
          existing.settlementId !== settlementId ||
          (dto.amountVnd !== undefined && BigInt(dto.amountVnd) !== existing.amountVnd)
        ) {
          throw new AppException(
            ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
            'Idempotency-Key đã được dùng cho lệnh chi trả khác',
            HttpStatus.CONFLICT,
          );
        }
        return this.mapPayout(existing);
      }

      const settlement = await tx.settlement.findUniqueOrThrow({
        where: { id: settlementId },
        include: {
          items: {
            orderBy: { id: 'asc' },
            include: {
              payable: { include: { collectionLot: true } },
              holds: {
                where: {
                  status: {
                    in: [DebtHoldStatus.ACTIVE, DebtHoldStatus.PARTIALLY_RELEASED],
                  },
                },
              },
              payoutAllocations: {
                include: { payout: { select: { status: true } } },
              },
            },
          },
          payouts: true,
        },
      });

      if (
        settlement.status !== SettlementStatus.FINALIZED &&
        settlement.status !== SettlementStatus.PAID
      ) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          'Chỉ có thể lập lệnh chi cho bảng kê đã FINALIZED',
          HttpStatus.CONFLICT,
        );
      }
      if (settlement.revision !== dto.revision) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Revision bảng kê không khớp',
          HttpStatus.CONFLICT,
        );
      }

      const activePayout = settlement.payouts.find(
        (p) =>
          p.status === PayoutStatus.CREATED ||
          p.status === PayoutStatus.PROCESSING ||
          p.status === PayoutStatus.UNKNOWN,
      );
      if (activePayout) {
        throw new AppException(
          ErrorCode.PAYOUT_IN_PROGRESS,
          'Đang có lệnh chi chưa hoàn tất hoặc đang chờ tra soát trên bảng kê này',
          HttpStatus.CONFLICT,
          { payoutId: activePayout.id, status: activePayout.status },
        );
      }

      const bankAccount = dto.bankAccountId
        ? await tx.vendorBankAccount.findUnique({ where: { id: dto.bankAccountId } })
        : await tx.vendorBankAccount.findFirst({
            where: { vendorId: settlement.vendorId },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });
      if (!bankAccount || bankAccount.vendorId !== settlement.vendorId) {
        throw new AppException(
          ErrorCode.INVALID_POLICY,
          'Nhà cung cấp chưa có tài khoản ngân hàng nhận chi trả hợp lệ',
          HttpStatus.CONFLICT,
        );
      }

      const itemRemainingList: Array<{ itemId: string; remainingVnd: bigint }> = [];
      let totalRemaining = 0n;

      for (const item of settlement.items) {
        if (item.payable.collectionLotId) {
          const lot = item.payable.collectionLot;
          if (!lot || lot.vendorEntitlementVnd <= 0n || lot.status === 'REVERSED') continue;
        }

        const paidAllocated = item.payoutAllocations
          .filter((a) => a.status === DebtAllocationStatus.APPLIED)
          .reduce((sum, a) => sum + a.amountVnd, 0n);

        const pendingAllocated = item.payoutAllocations
          .filter((a) => a.status === DebtAllocationStatus.PENDING)
          .reduce((sum, a) => sum + a.amountVnd, 0n);

        const activeHoldOnItem = item.holds.reduce(
          (sum, h) => sum + h.remainingAmountVnd,
          0n,
        );

        const byItemLimit = maxBigInt(
          0n,
          item.amountVnd - paidAllocated - pendingAllocated - activeHoldOnItem,
        );
        const payableAvailable = minBigInt(
          byItemLimit,
          item.payable.finalizedUnpaidAmountVnd,
        );
        itemRemainingList.push({ itemId: item.id, remainingVnd: payableAvailable });
        totalRemaining += payableAvailable;
      }

      if (totalRemaining <= 0n) {
        throw new AppException(
          ErrorCode.SETTLEMENT_HOLD_CHANGED,
          'Không còn số dư hợp lệ có thể chi trả (đã chi hết hoặc đang bị tạm giữ)',
          HttpStatus.CONFLICT,
        );
      }

      const payoutAmount =
        dto.amountVnd !== undefined ? BigInt(dto.amountVnd) : totalRemaining;
      if (payoutAmount <= 0n) {
        throw new AppException(
          ErrorCode.INVALID_AMOUNT,
          'Số tiền chi trả phải lớn hơn 0',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (payoutAmount > totalRemaining) {
        throw new AppException(
          ErrorCode.INSUFFICIENT_COLLECTABLE,
          `Số tiền chi (${payoutAmount}) vượt quá số dư còn có thể chi (${totalRemaining})`,
          HttpStatus.CONFLICT,
          {
            requestedAmountVnd: payoutAmount.toString(),
            remainingPayableVnd: totalRemaining.toString(),
          },
        );
      }

      const allocationsToCreate: Array<{ settlementItemId: string; amountVnd: bigint }> = [];
      let remainingToAllocate = payoutAmount;
      for (const row of itemRemainingList) {
        if (remainingToAllocate <= 0n) break;
        const take = minBigInt(remainingToAllocate, row.remainingVnd);
        if (take > 0n) {
          allocationsToCreate.push({ settlementItemId: row.itemId, amountVnd: take });
          remainingToAllocate -= take;
        }
      }

      const payout = await tx.vendorPayout.create({
        data: {
          settlementId: settlement.id,
          vendorId: settlement.vendorId,
          bankAccountSnapshotId: bankAccount.id,
          amountVnd: payoutAmount,
          status: PayoutStatus.PROCESSING,
          externalReference: `MOCK-PAYOUT-${randomUUID()}`,
          idempotencyKey: cleanKey,
          initiatedByUserId: adminUserId,
          allocations: {
            create: allocationsToCreate.map((a) => ({
              settlementItemId: a.settlementItemId,
              amountVnd: a.amountVnd,
              status: DebtAllocationStatus.PENDING,
            })),
          },
        },
        include: { bankAccountSnapshot: true, allocations: true },
      });

      await recordDebtAudit(tx, {
        actor: actor.userId ? actor : { ...actor, userId: adminUserId },
        action: 'PAYOUT_INITIATED',
        objectType: 'VENDOR_PAYOUT',
        objectId: payout.id,
        afterData: {
          settlementId: settlement.id,
          amountVnd: payoutAmount.toString(),
          bankAccountLast4: bankAccount.accountLast4,
        },
      });

      return this.mapPayout(payout);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async reconcileOrResolvePayout(
    adminUserId: string,
    payoutId: string,
    outcome: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'REVERSED',
    reason: string,
    externalReference?: string,
    expectedVersion?: number,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const pre = await tx.vendorPayout.findUnique({
        where: { id: payoutId },
        include: {
          allocations: {
            include: { settlementItem: { select: { payableId: true } } },
          },
        },
      });
      if (!pre) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy lệnh chi trả Vendor',
          HttpStatus.NOT_FOUND,
        );
      }

      const payableIds = Array.from(
        new Set(pre.allocations.map((a) => a.settlementItem.payableId)),
      ).sort();
      if (payableIds.length > 0) {
        await lockPayables(tx, payableIds);
      }
      await lockSettlement(tx, pre.settlementId);

      const payout = await tx.vendorPayout.findUniqueOrThrow({
        where: { id: payoutId },
        include: {
          bankAccountSnapshot: true,
          allocations: {
            orderBy: { settlementItemId: 'asc' },
            include: { settlementItem: { include: { payable: true } } },
          },
          settlement: {
            include: {
              items: {
                include: {
                  holds: {
                    where: {
                      status: {
                        in: [DebtHoldStatus.ACTIVE, DebtHoldStatus.PARTIALLY_RELEASED],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });

      if (expectedVersion !== undefined && payout.version !== expectedVersion) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Phiên bản lệnh chi đã thay đổi, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const effectiveActor = actor.userId ? actor : { ...actor, userId: adminUserId };
      const now = new Date();

      if (outcome === 'SUCCEEDED') {
        if (payout.status === PayoutStatus.SUCCEEDED) {
          return this.mapPayout(payout);
        }
        if (
          payout.status !== PayoutStatus.PROCESSING &&
          payout.status !== PayoutStatus.UNKNOWN &&
          payout.status !== PayoutStatus.CREATED
        ) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            `Không thể xác nhận thành công lệnh chi từ trạng thái ${payout.status}`,
            HttpStatus.CONFLICT,
          );
        }

        for (const alloc of payout.allocations) {
          if (alloc.status !== DebtAllocationStatus.PENDING) continue;
          const payable = await tx.payable.findUniqueOrThrow({
            where: { id: alloc.settlementItem.payableId },
          });

          if (payable.finalizedUnpaidAmountVnd < alloc.amountVnd) {
            throw new AppException(
              ErrorCode.LEDGER_MISMATCH,
              'Số dư đã chốt chưa trả của AP nhỏ hơn phân bổ lệnh chi',
              HttpStatus.CONFLICT,
            );
          }

          await tx.payable.update({
            where: { id: payable.id },
            data: {
              finalizedUnpaidAmountVnd: payable.finalizedUnpaidAmountVnd - alloc.amountVnd,
              outstandingAmountVnd: payable.outstandingAmountVnd - alloc.amountVnd,
              version: { increment: 1 },
            },
          });

          await this.ledger.appendEntry(tx, {
            debtType: DebtType.AP,
            payableId: payable.id,
            entryType: DebtLedgerEntryType.AP_PAYOUT_APPLIED,
            signedAmountVnd: -alloc.amountVnd,
            fromBucket: DebtBucket.FINALIZED_UNPAID,
            toBucket: DebtBucket.PAID,
            movementAmountVnd: alloc.amountVnd,
            referenceType: 'VENDOR_PAYOUT',
            referenceId: payout.id,
            idempotencyKey: `ap_payout:${payout.id}:${alloc.settlementItemId}`,
            effectiveAt: now,
            createdByUserId: adminUserId,
            reason,
          });

          await this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, payable.id);

          await tx.payoutAllocation.update({
            where: { id: alloc.id },
            data: { status: DebtAllocationStatus.APPLIED },
          });
        }

        const updatedPayout = await tx.vendorPayout.update({
          where: { id: payout.id },
          data: {
            status: PayoutStatus.SUCCEEDED,
            paidAt: now,
            failureReason: null,
            ...(externalReference ? { externalReference } : {}),
            version: { increment: 1 },
          },
          include: { bankAccountSnapshot: true, allocations: true },
        });

        const settlementRemaining = await this.computeSettlementRemainingPayable(
          tx,
          payout.settlementId,
        );
        if (settlementRemaining === 0n) {
          await tx.settlement.update({
            where: { id: payout.settlementId },
            data: {
              status:
                payout.settlement.status === SettlementStatus.PAID
                  ? SettlementStatus.RECONCILED
                  : SettlementStatus.PAID,
            },
          });
        }

        await recordDebtAudit(tx, {
          actor: effectiveActor,
          action: 'PAYOUT_SUCCEEDED',
          objectType: 'VENDOR_PAYOUT',
          objectId: payout.id,
          reason,
          afterData: {
            amountVnd: payout.amountVnd.toString(),
            externalReference: updatedPayout.externalReference,
          },
        });

        await enqueueDebtOutbox(tx, 'VendorPayoutSucceeded', payout.id, {
          payoutId: payout.id,
          settlementId: payout.settlementId,
          providerReference: updatedPayout.externalReference,
          amountVnd: payout.amountVnd.toString(),
          allocationRefs: payout.allocations.map((a) => a.id),
          verifiedAt: now.toISOString(),
        });

        return this.mapPayout(updatedPayout);
      }

      if (outcome === 'FAILED') {
        if (payout.status === PayoutStatus.FAILED) {
          return this.mapPayout(payout);
        }
        if (
          payout.status !== PayoutStatus.PROCESSING &&
          payout.status !== PayoutStatus.UNKNOWN &&
          payout.status !== PayoutStatus.CREATED
        ) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            `Không thể chuyển thất bại lệnh chi từ trạng thái ${payout.status}`,
            HttpStatus.CONFLICT,
          );
        }

        await tx.payoutAllocation.updateMany({
          where: { payoutId: payout.id, status: DebtAllocationStatus.PENDING },
          data: { status: DebtAllocationStatus.RELEASED },
        });

        const updatedPayout = await tx.vendorPayout.update({
          where: { id: payout.id },
          data: {
            status: PayoutStatus.FAILED,
            failureReason: reason,
            ...(externalReference ? { externalReference } : {}),
            version: { increment: 1 },
          },
          include: { bankAccountSnapshot: true, allocations: true },
        });

        await recordDebtAudit(tx, {
          actor: effectiveActor,
          action: 'PAYOUT_FAILED',
          objectType: 'VENDOR_PAYOUT',
          objectId: payout.id,
          reason,
        });

        return this.mapPayout(updatedPayout);
      }

      if (outcome === 'UNKNOWN') {
        if (payout.status === PayoutStatus.UNKNOWN) {
          return this.mapPayout(payout);
        }
        if (
          payout.status !== PayoutStatus.PROCESSING &&
          payout.status !== PayoutStatus.CREATED
        ) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            `Không thể chuyển UNKNOWN từ trạng thái ${payout.status}`,
            HttpStatus.CONFLICT,
          );
        }

        const updatedPayout = await tx.vendorPayout.update({
          where: { id: payout.id },
          data: {
            status: PayoutStatus.UNKNOWN,
            failureReason: reason,
            version: { increment: 1 },
          },
          include: { bankAccountSnapshot: true, allocations: true },
        });

        await recordDebtAudit(tx, {
          actor: effectiveActor,
          action: 'PAYOUT_UNKNOWN',
          objectType: 'VENDOR_PAYOUT',
          objectId: payout.id,
          reason,
        });

        return this.mapPayout(updatedPayout);
      }

      // REVERSED
      if (payout.status === PayoutStatus.REVERSED) {
        return this.mapPayout(payout);
      }
      if (payout.status !== PayoutStatus.SUCCEEDED) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Chỉ có thể đảo lệnh chi đã SUCCEEDED (hiện tại: ${payout.status})`,
          HttpStatus.CONFLICT,
        );
      }

      for (const alloc of payout.allocations) {
        if (alloc.status !== DebtAllocationStatus.APPLIED) continue;

        const originalEntry = await tx.debtLedgerEntry.findUnique({
          where: { idempotencyKey: `ap_payout:${payout.id}:${alloc.settlementItemId}` },
        });

        await tx.payable.update({
          where: { id: alloc.settlementItem.payableId },
          data: {
            finalizedUnpaidAmountVnd: { increment: alloc.amountVnd },
            outstandingAmountVnd: { increment: alloc.amountVnd },
            version: { increment: 1 },
          },
        });

        await this.ledger.appendEntry(tx, {
          debtType: DebtType.AP,
          payableId: alloc.settlementItem.payableId,
          entryType: DebtLedgerEntryType.AP_PAYOUT_REVERSED,
          signedAmountVnd: alloc.amountVnd,
          fromBucket: DebtBucket.PAID,
          toBucket: DebtBucket.FINALIZED_UNPAID,
          movementAmountVnd: alloc.amountVnd,
          referenceType: 'VENDOR_PAYOUT_REVERSAL',
          referenceId: payout.id,
          idempotencyKey: `ap_payout_rev:${payout.id}:${alloc.settlementItemId}`,
          effectiveAt: now,
          createdByUserId: adminUserId,
          reversalOfId: originalEntry?.id ?? null,
          reason,
        });

        await this.ledger.verifyObligationLedgerConsistency(
          tx,
          DebtType.AP,
          alloc.settlementItem.payableId,
        );

        await tx.payoutAllocation.update({
          where: { id: alloc.id },
          data: { status: DebtAllocationStatus.REVERSED },
        });
      }

      const updatedPayout = await tx.vendorPayout.update({
        where: { id: payout.id },
        data: {
          status: PayoutStatus.REVERSED,
          failureReason: reason,
          version: { increment: 1 },
        },
        include: { bankAccountSnapshot: true, allocations: true },
      });

      if (
        payout.settlement.status === SettlementStatus.PAID ||
        payout.settlement.status === SettlementStatus.RECONCILED
      ) {
        await tx.settlement.update({
          where: { id: payout.settlementId },
          data: { status: SettlementStatus.FINALIZED },
        });
      }

      await recordDebtAudit(tx, {
        actor: effectiveActor,
        action: 'PAYOUT_REVERSED_EXCEPTION',
        objectType: 'VENDOR_PAYOUT',
        objectId: payout.id,
        reason,
        afterData: {
          settlementId: payout.settlementId,
          amountVnd: payout.amountVnd.toString(),
        },
      });

      await enqueueDebtOutbox(tx, 'VendorPayoutReversed', payout.id, {
        payoutId: payout.id,
        settlementId: payout.settlementId,
        providerReference: payout.externalReference,
        amountVnd: payout.amountVnd.toString(),
        allocationRefs: payout.allocations.map((a) => a.id),
        verifiedAt: now.toISOString(),
      });

      return this.mapPayout(updatedPayout);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async createDebtAgreement(
    adminUserId: string,
    settlementId: string,
    dto: CreateDebtAgreementDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
    onCreated?: (tx: Prisma.TransactionClient, agreement: DebtAgreement) => Promise<void>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await lockSettlement(tx, settlementId);

      const settlement = await tx.settlement.findUnique({
        where: { id: settlementId },
      });
      if (!settlement) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy bảng kê đối soát',
          HttpStatus.NOT_FOUND,
        );
      }
      if (settlement.revision !== dto.revision) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Revision bảng kê không khớp',
          HttpStatus.CONFLICT,
        );
      }

      const documentId = randomUUID();
      const agreement = await tx.debtAgreement.create({
        data: {
          documentId,
          vendorId: settlement.vendorId,
          settlementId: settlement.id,
          type: dto.type,
          status: DebtAgreementStatus.PENDING_SIGNATURE,
          reason: dto.reason,
        },
      });

      await recordDebtAudit(tx, {
        actor: actor.userId ? actor : { ...actor, userId: adminUserId },
        action: 'DEBT_AGREEMENT_CREATED',
        objectType: 'DEBT_AGREEMENT',
        objectId: agreement.id,
        reason: dto.reason,
        afterData: {
          documentId: agreement.documentId,
          settlementId: settlement.id,
          type: agreement.type,
          status: agreement.status,
        },
      });

      await onCreated?.(tx, agreement);

      await enqueueDebtOutbox(tx, 'DebtAgreementRequested', agreement.id, {
        agreementId: agreement.id,
        documentId: agreement.documentId,
        vendorId: settlement.vendorId,
        settlementId: settlement.id,
        type: agreement.type,
      });

      return agreement;
    }, DEBT_TRANSACTION_OPTIONS);
  }

  /**
   * Integration hook cho sự kiện AgreementEffective từ Kaggri Sign / Contract Module.
   */
  async applyAgreementEffective(
    documentId: string,
    effectiveAt: Date = new Date(),
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    return this.prisma.$transaction(
      (tx) => this.applyAgreementEffectiveInTransaction(tx, documentId, effectiveAt, actor),
      DEBT_TRANSACTION_OPTIONS,
    );
  }

  /** Cho phép bước ký cuối cùng và việc kích hoạt biên bản nằm trong cùng một transaction. */
  async applyAgreementEffectiveInTransaction(
    tx: Prisma.TransactionClient,
    documentId: string,
    effectiveAt: Date,
    actor: DebtActor,
  ) {
    const agreement = await tx.debtAgreement.findUnique({
      where: { documentId },
    });
    if (!agreement) {
      throw new AppException(
        ErrorCode.AGREEMENT_NOT_FOUND,
        'Không tìm thấy biên bản G3 tương ứng',
        HttpStatus.NOT_FOUND,
      );
    }
    if (agreement.status === DebtAgreementStatus.EFFECTIVE) {
      return agreement;
    }
    if (agreement.status === DebtAgreementStatus.CANCELLED) {
      throw new AppException(
        ErrorCode.INVALID_TRANSITION,
        'Biên bản G3 đã bị hủy',
        HttpStatus.CONFLICT,
      );
    }

    const updated = await tx.debtAgreement.update({
      where: { id: agreement.id },
      data: {
        status: DebtAgreementStatus.EFFECTIVE,
        effectiveAt,
      },
    });

    await recordDebtAudit(tx, {
      actor,
      action: 'DEBT_AGREEMENT_EFFECTIVE',
      objectType: 'DEBT_AGREEMENT',
      objectId: agreement.id,
      afterData: {
        documentId,
        effectiveAt: effectiveAt.toISOString(),
      },
    });

    return updated;
  }

  async listVendorSettlements(vendorUserId: string, query: SettlementQueryDto) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    return this.listSettlementsInternal({ ...query, vendorId: vendor.id }, 'VENDOR');
  }

  async listAdminSettlements(query: SettlementQueryDto) {
    return this.listSettlementsInternal(query, 'ADMIN');
  }

  async getVendorSettlementDetail(vendorUserId: string, settlementId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const settlement = await this.fetchSettlementDetailOrThrow(settlementId);
    if (settlement.vendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập bảng kê của nhà cung cấp khác',
        HttpStatus.FORBIDDEN,
      );
    }
    return this.mapSettlementDetail(settlement, 'VENDOR');
  }

  async getAdminSettlementDetail(settlementId: string) {
    const settlement = await this.fetchSettlementDetailOrThrow(settlementId);
    return this.mapSettlementDetail(settlement, 'ADMIN');
  }

  async listVendorPayouts(vendorUserId: string, query: PayoutQueryDto) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    return this.listPayoutsInternal({ ...query, vendorId: vendor.id });
  }

  async listAdminPayouts(query: PayoutQueryDto) {
    return this.listPayoutsInternal(query);
  }

  async getAdminPayoutDetail(payoutId: string) {
    const payout = await this.prisma.vendorPayout.findUnique({
      where: { id: payoutId },
      include: {
        bankAccountSnapshot: true,
        allocations: { orderBy: { settlementItemId: 'asc' } },
      },
    });
    if (!payout) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy lệnh chi trả',
        HttpStatus.NOT_FOUND,
      );
    }
    return this.mapPayout(payout);
  }

  private async listSettlementsInternal(
    query: SettlementQueryDto,
    role: 'VENDOR' | 'ADMIN',
  ) {
    const { page, limit, skip } = normalizePagination(query);
    const { fromDate, toDate } = parseDateRange(query.from, query.to);
    const where: Record<string, unknown> = {};
    if (query.vendorId) where.vendorId = query.vendorId;
    if (query.status) where.status = query.status;
    if (fromDate || toDate) {
      where.periodStart = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    }

    const [total, settlements] = await Promise.all([
      this.prisma.settlement.count({ where }),
      this.prisma.settlement.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ periodEnd: 'desc' }, { createdAt: 'desc' }],
        include: {
          items: { include: { holds: true, payoutAllocations: true } },
          payouts: { orderBy: { createdAt: 'desc' } },
          debtAgreements: true,
        },
      }),
    ]);

    return {
      items: settlements.map((s) => this.mapSettlementSummary(s, role)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async listPayoutsInternal(query: PayoutQueryDto) {
    const { page, limit, skip } = normalizePagination(query);
    const where: Record<string, unknown> = {};
    if (query.vendorId) where.vendorId = query.vendorId;
    if (query.settlementId) where.settlementId = query.settlementId;
    if (query.status) where.status = query.status;

    const [total, payouts] = await Promise.all([
      this.prisma.vendorPayout.count({ where }),
      this.prisma.vendorPayout.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          bankAccountSnapshot: true,
          allocations: { orderBy: { settlementItemId: 'asc' } },
        },
      }),
    ]);

    return {
      items: payouts.map((p) => this.mapPayout(p)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async fetchSettlementDetailOrThrow(settlementId: string) {
    const settlement = await this.prisma.settlement.findUnique({
      where: { id: settlementId },
      include: {
        items: {
          orderBy: { id: 'asc' },
          include: {
            payable: true,
            holds: true,
            payoutAllocations: true,
          },
        },
        payouts: {
          orderBy: { createdAt: 'desc' },
          include: { bankAccountSnapshot: true },
        },
        debtAgreements: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!settlement) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy bảng kê đối soát',
        HttpStatus.NOT_FOUND,
      );
    }
    return settlement;
  }

  private async computeSettlementRemainingPayable(
    tx: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
    settlementId: string,
  ): Promise<bigint> {
    const items = await tx.settlementItem.findMany({
      where: { settlementId },
      include: {
        payoutAllocations: { where: { status: DebtAllocationStatus.APPLIED } },
        holds: {
          where: {
            status: { in: [DebtHoldStatus.ACTIVE, DebtHoldStatus.PARTIALLY_RELEASED] },
          },
        },
      },
    });
    let remaining = 0n;
    for (const item of items) {
      const paid = item.payoutAllocations.reduce((s, a) => s + a.amountVnd, 0n);
      const held = item.holds.reduce((s, h) => s + h.remainingAmountVnd, 0n);
      remaining += maxBigInt(0n, item.amountVnd - paid - held);
    }
    return remaining;
  }

  private async requireVendorByUserId(userId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { userId },
      select: { id: true, displayName: true },
    });
    if (!vendor) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Tài khoản chưa có hồ sơ nhà cung cấp',
        HttpStatus.FORBIDDEN,
      );
    }
    return vendor;
  }

  private mapBankAccount(account: VendorBankAccount) {
    return {
      id: account.id,
      vendorId: account.vendorId,
      bankName: account.bankName,
      accountHolder: account.accountHolder,
      maskedAccountNumber: account.maskedAccountNumber,
      accountLast4: account.accountLast4,
      isDefault: account.isDefault,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }

  private mapSettlementSummary(
    settlement: Settlement & {
      items?: Array<{
        amountVnd: bigint;
        holds?: Array<{ status: DebtHoldStatus; remainingAmountVnd: bigint }>;
        payoutAllocations?: Array<{ status: DebtAllocationStatus; amountVnd: bigint }>;
      }>;
      payouts?: Array<{ status: PayoutStatus; amountVnd: bigint }>;
    },
    role: 'VENDOR' | 'ADMIN' = 'ADMIN',
  ) {
    const items = settlement.items ?? [];
    const paidAmountVnd = (settlement.payouts ?? [])
      .filter((p) => p.status === PayoutStatus.SUCCEEDED)
      .reduce((s, p) => s + p.amountVnd, 0n);

    const heldAfterFinalizationVnd = items.reduce((sum, item) => {
      const itemHolds = (item.holds ?? [])
        .filter(
          (h) =>
            h.status === DebtHoldStatus.ACTIVE ||
            h.status === DebtHoldStatus.PARTIALLY_RELEASED,
        )
        .reduce((hSum, h) => hSum + h.remainingAmountVnd, 0n);
      return sum + itemHolds;
    }, 0n);

    const remainingPayableVnd = maxBigInt(
      0n,
      settlement.netPayableVnd - paidAmountVnd - heldAfterFinalizationVnd,
    );
    const latestPayoutStatus = settlement.payouts?.[0]?.status ?? null;

    const allowedActions: string[] = ['VIEW_DETAIL'];
    if (role === 'ADMIN') {
      if (
        settlement.status === SettlementStatus.DRAFT ||
        settlement.status === SettlementStatus.CALCULATED ||
        settlement.status === SettlementStatus.UNDER_REVIEW
      ) {
        allowedActions.push('CALCULATE');
      }
      if (
        (settlement.status === SettlementStatus.CALCULATED ||
          settlement.status === SettlementStatus.UNDER_REVIEW) &&
        items.length > 0
      ) {
        allowedActions.push('FINALIZE');
      }
      if (
        (settlement.status === SettlementStatus.FINALIZED ||
          settlement.status === SettlementStatus.PAID) &&
        remainingPayableVnd > 0n
      ) {
        allowedActions.push('INITIATE_PAYOUT');
      }
      allowedActions.push('CREATE_G3_AGREEMENT');
    } else if (settlement.status === SettlementStatus.UNDER_REVIEW) {
      allowedActions.push('CONFIRM', 'DISPUTE');
    }

    return {
      id: settlement.id,
      vendorId: settlement.vendorId,
      periodStart: settlement.periodStart,
      periodEnd: settlement.periodEnd,
      netPayableVnd: settlement.netPayableVnd,
      paidAmountVnd,
      heldAfterFinalizationVnd,
      remainingPayableVnd,
      status: settlement.status,
      payoutStatus: latestPayoutStatus,
      revision: settlement.revision,
      finalizedAt: settlement.finalizedAt,
      vendorConfirmedRevision: settlement.vendorConfirmedRevision,
      vendorDisputeReason: settlement.vendorDisputeReason,
      allowedActions,
    };
  }

  private mapSettlementDetail(
    settlement: Settlement & {
      items: Array<{
        id: string;
        payableId: string;
        sourceEntryId: string | null;
        amountVnd: bigint;
        reservedAmountVnd: bigint;
        snapshotData: unknown;
        holds: Array<{
          id: string;
          disputeId: string;
          heldAmountVnd: bigint;
          remainingAmountVnd: bigint;
          status: DebtHoldStatus;
        }>;
        payoutAllocations: Array<{
          payoutId: string;
          amountVnd: bigint;
          status: DebtAllocationStatus;
        }>;
      }>;
      payouts: Array<{
        id: string;
        amountVnd: bigint;
        status: PayoutStatus;
        externalReference: string | null;
        paidAt: Date | null;
        bankAccountSnapshot?: VendorBankAccount;
      }>;
      debtAgreements: Array<{
        id: string;
        documentId: string;
        type: string;
        status: DebtAgreementStatus;
        effectiveAt: Date | null;
        reason: string | null;
      }>;
    },
    role: 'VENDOR' | 'ADMIN' = 'ADMIN',
  ) {
    const summary = this.mapSettlementSummary(settlement, role);
    return {
      ...summary,
      snapshotHash: settlement.snapshotHash,
      items: settlement.items.map((item) => ({
        id: item.id,
        payableId: item.payableId,
        sourceEntryId: item.sourceEntryId,
        amountVnd: item.amountVnd,
        reservedAmountVnd: item.reservedAmountVnd,
        snapshotData: item.snapshotData,
        holds: item.holds,
        payoutAllocations: item.payoutAllocations,
      })),
      vendorResponse: {
        confirmedRevision: settlement.vendorConfirmedRevision,
        disputeReason: settlement.vendorDisputeReason,
      },
      payoutRefs: settlement.payouts.map((p) => ({
        id: p.id,
        amountVnd: p.amountVnd,
        status: p.status,
        externalReference: p.externalReference,
        paidAt: p.paidAt,
        maskedBankAccount: p.bankAccountSnapshot?.maskedAccountNumber ?? null,
      })),
      agreements: settlement.debtAgreements,
    };
  }

  private mapPayout(
    payout: VendorPayout & {
      bankAccountSnapshot?: VendorBankAccount | null;
      allocations?: Array<{
        id: string;
        settlementItemId: string;
        amountVnd: bigint;
        status: DebtAllocationStatus;
      }>;
    },
  ) {
    const allowedActions: string[] = ['VIEW_DETAIL'];
    if (
      payout.status === PayoutStatus.PROCESSING ||
      payout.status === PayoutStatus.UNKNOWN ||
      payout.status === PayoutStatus.SUCCEEDED
    ) {
      allowedActions.push('RECONCILE');
    }

    return {
      id: payout.id,
      settlementId: payout.settlementId,
      vendorId: payout.vendorId,
      amountVnd: payout.amountVnd,
      status: payout.status,
      paidAt: payout.paidAt,
      maskedBankAccount: payout.bankAccountSnapshot?.maskedAccountNumber ?? null,
      bankName: payout.bankAccountSnapshot?.bankName ?? null,
      accountHolder: payout.bankAccountSnapshot?.accountHolder ?? null,
      externalReference: payout.externalReference,
      failureReason: payout.failureReason,
      version: payout.version,
      createdAt: payout.createdAt,
      updatedAt: payout.updatedAt,
      allocations: (payout.allocations ?? []).map((a) => ({
        id: a.id,
        settlementItemId: a.settlementItemId,
        amountVnd: a.amountVnd,
        status: a.status,
      })),
      allowedActions,
    };
  }
}
