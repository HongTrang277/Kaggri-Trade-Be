import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  CollectionLotStatus,
  CreditAccountStatus,
  CreditReservationStatus,
  DebtLedgerEntryType,
  DebtRecordStatus,
  DebtType,
  ExtensionRequestStatus,
  PayoutStatus,
} from '../../../generated/prisma/enums.js';
import { lockReceivables } from '../../debt-core/debt-lock.js';
import { SYSTEM_DEBT_ACTOR, type DebtActor } from '../debt.decorator.js';
import {
  AGING_BUCKET_KEYS,
  AGING_BUCKET_LABELS,
  absBigInt,
  buildCsv,
  classifyAgingBucket,
  computeDueStatus,
  computePayableStatus,
  computeReceivablePaymentStatus,
  DEBT_TRANSACTION_OPTIONS,
  maxBigInt,
  normalizePagination,
  parseDateRange,
  recordDebtAudit,
  type AgingBucketKey,
} from '../debt.helpers.js';
import type {
  AdminExtensionQueryDto,
  AdminHoldQueryDto,
  AdminPayableQueryDto,
  AdminReceivableQueryDto,
  BuyerDebtQueryDto,
  CreateExtensionRequestDto,
  ReviewExtensionRequestDto,
  VendorCollectionQueryDto,
  VendorExtensionQueryDto,
  VendorLedgerQueryDto,
  VendorPayableQueryDto,
} from '../dto/debt.dto.js';

@Injectable()
export class DebtExtensionReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async requestExtension(
    buyerId: string,
    receivableId: string,
    dto: CreateExtensionRequestDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const requestedDueAt = new Date(dto.requestedDueAt);
    if (Number.isNaN(requestedDueAt.getTime())) {
      throw new AppException(
        ErrorCode.INVALID_DUE_DATE,
        'requestedDueAt không hợp lệ',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await lockReceivables(tx, [receivableId]);

      const receivable = await tx.receivable.findUnique({
        where: { id: receivableId },
      });
      if (!receivable) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy khoản phải thu',
          HttpStatus.NOT_FOUND,
        );
      }
      if (receivable.buyerId !== buyerId) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền xin gia hạn khoản phải thu này',
          HttpStatus.FORBIDDEN,
        );
      }
      if (receivable.recordStatus !== DebtRecordStatus.OPEN || receivable.outstandingAmountVnd <= 0n) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          'Khoản phải thu đã đóng, không thể xin gia hạn',
          HttpStatus.CONFLICT,
        );
      }
      if (receivable.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Phiên bản khoản phải thu đã thay đổi, vui lòng tải lại',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      if (requestedDueAt <= receivable.dueAt || requestedDueAt <= now) {
        throw new AppException(
          ErrorCode.INVALID_DUE_DATE,
          'Ngày gia hạn đề xuất phải nằm ở tương lai và lớn hơn hạn hiện tại',
          HttpStatus.BAD_REQUEST,
        );
      }

      const openRequest = await tx.extensionRequest.findFirst({
        where: {
          receivableId: receivable.id,
          status: ExtensionRequestStatus.SUBMITTED,
        },
      });
      if (openRequest) {
        throw new AppException(
          ErrorCode.DUPLICATE_APPLICATION,
          'Đã có yêu cầu gia hạn đang chờ duyệt cho khoản phải thu này',
          HttpStatus.CONFLICT,
        );
      }

      const created = await tx.extensionRequest.create({
        data: {
          receivableId: receivable.id,
          requestedByUserId: buyerId,
          requestedDueAt,
          reason: dto.reason,
          status: ExtensionRequestStatus.SUBMITTED,
        },
      });

      await recordDebtAudit(tx, {
        actor: actor.userId ? actor : { ...actor, userId: buyerId },
        action: 'EXTENSION_REQUESTED',
        objectType: 'EXTENSION_REQUEST',
        objectId: created.id,
        reason: dto.reason,
        afterData: {
          receivableId: receivable.id,
          currentDueAt: receivable.dueAt.toISOString(),
          requestedDueAt: requestedDueAt.toISOString(),
        },
      });

      return created;
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async listBuyerExtensions(buyerId: string) {
    return this.prisma.extensionRequest.findMany({
      where: { receivable: { buyerId } },
      orderBy: { createdAt: 'desc' },
      include: {
        receivable: {
          select: {
            id: true,
            vendorOrderId: true,
            dueAt: true,
            outstandingAmountVnd: true,
            recordStatus: true,
          },
        },
      },
    });
  }

  async listVendorExtensions(vendorUserId: string, query: VendorExtensionQueryDto = {}) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const { page, limit, skip } = normalizePagination(query);
    const where: Record<string, unknown> = {
      receivable: { creditorVendorId: vendor.id },
    };
    if (query.status) where.status = query.status;

    const [total, items] = await Promise.all([
      this.prisma.extensionRequest.count({ where }),
      this.prisma.extensionRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          receivable: {
            select: {
              id: true,
              buyerId: true,
              creditorVendorId: true,
              vendorOrderId: true,
              dueAt: true,
              originalDueAt: true,
              outstandingAmountVnd: true,
              recordStatus: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async reviewVendorExtension(
    vendorUserId: string,
    extensionId: string,
    approve: boolean,
    dto: ReviewExtensionRequestDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    const vendor = await this.requireVendorByUserId(vendorUserId);

    return this.prisma.$transaction(async (tx) => {
      const pre = await tx.extensionRequest.findUnique({
        where: { id: extensionId },
        select: { id: true, receivableId: true },
      });
      if (!pre) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy yêu cầu gia hạn',
          HttpStatus.NOT_FOUND,
        );
      }

      await lockReceivables(tx, [pre.receivableId]);

      const ext = await tx.extensionRequest.findUniqueOrThrow({
        where: { id: extensionId },
      });
      const receivable = await tx.receivable.findUniqueOrThrow({
        where: { id: ext.receivableId },
      });

      if (receivable.creditorVendorId !== vendor.id) {
        throw new AppException(
          ErrorCode.FORBIDDEN,
          'Bạn không có quyền duyệt gia hạn khoản phải thu của nhà cung cấp khác',
          HttpStatus.FORBIDDEN,
        );
      }

      if (ext.status !== ExtensionRequestStatus.SUBMITTED) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Yêu cầu gia hạn đã ở trạng thái ${ext.status}`,
          HttpStatus.CONFLICT,
        );
      }
      if (ext.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Phiên bản yêu cầu gia hạn đã thay đổi',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      const effectiveActor = actor.userId ? actor : { ...actor, userId: vendorUserId };

      if (!approve) {
        const rejected = await tx.extensionRequest.update({
          where: { id: ext.id },
          data: {
            status: ExtensionRequestStatus.REJECTED,
            reviewedByUserId: vendorUserId,
            reviewedAt: now,
            decisionReason: dto.reason,
            version: { increment: 1 },
          },
        });

        await recordDebtAudit(tx, {
          actor: effectiveActor,
          action: 'EXTENSION_REJECTED',
          objectType: 'EXTENSION_REQUEST',
          objectId: ext.id,
          reason: dto.reason,
        });

        return rejected;
      }

      if (receivable.recordStatus !== DebtRecordStatus.OPEN || receivable.outstandingAmountVnd <= 0n) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          'Không thể gia hạn cho khoản phải thu đã đóng',
          HttpStatus.CONFLICT,
        );
      }

      const newDueAt = dto.newDueAt ? new Date(dto.newDueAt) : ext.requestedDueAt;
      if (Number.isNaN(newDueAt.getTime()) || newDueAt <= receivable.dueAt) {
        throw new AppException(
          ErrorCode.INVALID_DUE_DATE,
          'Ngày đến hạn mới phải lớn hơn ngày đến hạn hiện tại',
          HttpStatus.BAD_REQUEST,
        );
      }

      await tx.receivable.update({
        where: { id: receivable.id },
        data: {
          dueAt: newDueAt,
          version: { increment: 1 },
        },
      });

      await tx.dueDateHistory.create({
        data: {
          receivableId: receivable.id,
          oldDueAt: receivable.dueAt,
          newDueAt,
          approvalRef: `EXT-${ext.id}`,
          approvedByUserId: vendorUserId,
        },
      });

      const approved = await tx.extensionRequest.update({
        where: { id: ext.id },
        data: {
          status: ExtensionRequestStatus.APPROVED,
          reviewedByUserId: vendorUserId,
          reviewedAt: now,
          decisionReason: dto.reason,
          version: { increment: 1 },
        },
      });

      await recordDebtAudit(tx, {
        actor: effectiveActor,
        action: 'EXTENSION_APPROVED',
        objectType: 'EXTENSION_REQUEST',
        objectId: ext.id,
        reason: dto.reason,
        beforeData: { dueAt: receivable.dueAt.toISOString() },
        afterData: { dueAt: newDueAt.toISOString(), receivableId: receivable.id },
      });

      return approved;
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async listAdminExtensions(query: AdminExtensionQueryDto) {
    const { page, limit, skip } = normalizePagination(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;

    const [total, items] = await Promise.all([
      this.prisma.extensionRequest.count({ where }),
      this.prisma.extensionRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          receivable: {
            select: {
              id: true,
              buyerId: true,
              vendorOrderId: true,
              dueAt: true,
              originalDueAt: true,
              outstandingAmountVnd: true,
              recordStatus: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async reviewExtension(
    adminUserId: string,
    extensionId: string,
    approve: boolean,
    dto: ReviewExtensionRequestDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const pre = await tx.extensionRequest.findUnique({
        where: { id: extensionId },
        select: { id: true, receivableId: true },
      });
      if (!pre) {
        throw new AppException(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Không tìm thấy yêu cầu gia hạn',
          HttpStatus.NOT_FOUND,
        );
      }

      await lockReceivables(tx, [pre.receivableId]);

      const ext = await tx.extensionRequest.findUniqueOrThrow({
        where: { id: extensionId },
      });
      const receivable = await tx.receivable.findUniqueOrThrow({
        where: { id: ext.receivableId },
      });

      if (ext.status !== ExtensionRequestStatus.SUBMITTED) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          `Yêu cầu gia hạn đã ở trạng thái ${ext.status}`,
          HttpStatus.CONFLICT,
        );
      }
      if (ext.version !== dto.version) {
        throw new AppException(
          ErrorCode.STALE_VERSION,
          'Phiên bản yêu cầu gia hạn đã thay đổi',
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      const effectiveActor = actor.userId ? actor : { ...actor, userId: adminUserId };

      if (!approve) {
        const rejected = await tx.extensionRequest.update({
          where: { id: ext.id },
          data: {
            status: ExtensionRequestStatus.REJECTED,
            reviewedByUserId: adminUserId,
            reviewedAt: now,
            decisionReason: dto.reason,
            version: { increment: 1 },
          },
        });

        await recordDebtAudit(tx, {
          actor: effectiveActor,
          action: 'EXTENSION_REJECTED',
          objectType: 'EXTENSION_REQUEST',
          objectId: ext.id,
          reason: dto.reason,
        });

        return rejected;
      }

      if (receivable.recordStatus !== DebtRecordStatus.OPEN || receivable.outstandingAmountVnd <= 0n) {
        throw new AppException(
          ErrorCode.INVALID_TRANSITION,
          'Không thể gia hạn cho khoản phải thu đã đóng',
          HttpStatus.CONFLICT,
        );
      }

      const newDueAt = dto.newDueAt ? new Date(dto.newDueAt) : ext.requestedDueAt;
      if (Number.isNaN(newDueAt.getTime()) || newDueAt <= receivable.dueAt) {
        throw new AppException(
          ErrorCode.INVALID_DUE_DATE,
          'Ngày đến hạn mới phải lớn hơn ngày đến hạn hiện tại',
          HttpStatus.BAD_REQUEST,
        );
      }

      await tx.receivable.update({
        where: { id: receivable.id },
        data: {
          dueAt: newDueAt,
          version: { increment: 1 },
        },
      });

      await tx.dueDateHistory.create({
        data: {
          receivableId: receivable.id,
          oldDueAt: receivable.dueAt,
          newDueAt,
          approvalRef: `EXT-${ext.id}`,
          approvedByUserId: adminUserId,
        },
      });

      const approved = await tx.extensionRequest.update({
        where: { id: ext.id },
        data: {
          status: ExtensionRequestStatus.APPROVED,
          reviewedByUserId: adminUserId,
          reviewedAt: now,
          decisionReason: dto.reason,
          version: { increment: 1 },
        },
      });

      await recordDebtAudit(tx, {
        actor: effectiveActor,
        action: 'EXTENSION_APPROVED',
        objectType: 'EXTENSION_REQUEST',
        objectId: ext.id,
        reason: dto.reason,
        beforeData: { dueAt: receivable.dueAt.toISOString() },
        afterData: { dueAt: newDueAt.toISOString(), receivableId: receivable.id },
      });

      return approved;
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async getBuyerStatement(
    buyerId: string,
    from?: string,
    to?: string,
    format: 'json' | 'csv' = 'json',
  ) {
    const { fromDate, toDate } = parseDateRange(from, to);

    const allEntries = await this.prisma.debtLedgerEntry.findMany({
      where: {
        debtType: DebtType.AR,
        receivable: { buyerId },
      },
      orderBy: [{ effectiveAt: 'asc' }, { id: 'asc' }],
      include: {
        receivable: {
          select: { vendorOrderId: true, acceptanceRef: true, paymentMode: true },
        },
      },
    });

    let opening = 0n;
    let created = 0n;
    let increase = 0n;
    let decrease = 0n;
    let paid = 0n;
    let reversed = 0n;
    const entriesInRange: typeof allEntries = [];

    for (const entry of allEntries) {
      if (fromDate && entry.effectiveAt < fromDate) {
        opening += entry.signedAmountVnd;
        continue;
      }
      if (toDate && entry.effectiveAt > toDate) {
        continue;
      }

      entriesInRange.push(entry);

      switch (entry.entryType) {
        case DebtLedgerEntryType.AR_RECOGNIZED:
          created += entry.signedAmountVnd;
          break;
        case DebtLedgerEntryType.AR_ADJUSTMENT_INCREASE:
          increase += entry.signedAmountVnd;
          break;
        case DebtLedgerEntryType.AR_PAYMENT_REVERSED:
          increase += entry.signedAmountVnd;
          reversed += entry.signedAmountVnd;
          break;
        case DebtLedgerEntryType.AR_ADJUSTMENT_DECREASE:
        case DebtLedgerEntryType.AR_VOIDED:
          decrease += absBigInt(entry.signedAmountVnd);
          break;
        case DebtLedgerEntryType.AR_PAYMENT_APPLIED:
          paid += absBigInt(entry.signedAmountVnd);
          break;
        default:
          break;
      }
    }

    const netPaid = paid - reversed;
    const closing =
      opening +
      entriesInRange.reduce((sum, e) => sum + e.signedAmountVnd, 0n);

    if (format === 'csv') {
      const csv = buildCsv(
        [
          'entryId',
          'effectiveAt',
          'receivableId',
          'vendorOrderId',
          'entryType',
          'signedAmountVnd',
          'referenceType',
          'referenceId',
          'reason',
        ],
        entriesInRange.map((e) => [
          e.id,
          e.effectiveAt.toISOString(),
          e.receivableId ?? '',
          e.receivable?.vendorOrderId ?? '',
          e.entryType,
          e.signedAmountVnd.toString(),
          e.referenceType,
          e.referenceId,
          e.reason ?? '',
        ]),
      );
      return {
        format: 'csv' as const,
        filename: `buyer-debt-statement-${new Date().toISOString().slice(0, 10)}.csv`,
        contentType: 'text/csv; charset=utf-8',
        csv,
      };
    }

    return {
      format: 'json' as const,
      from: fromDate?.toISOString() ?? null,
      to: toDate?.toISOString() ?? null,
      opening,
      created,
      increase,
      decrease,
      netPaid,
      closing,
      entries: entriesInRange.map((e) => ({
        id: e.id,
        receivableId: e.receivableId,
        vendorOrderId: e.receivable?.vendorOrderId ?? null,
        entryType: e.entryType,
        signedAmountVnd: e.signedAmountVnd,
        referenceType: e.referenceType,
        referenceId: e.referenceId,
        effectiveAt: e.effectiveAt,
        reason: e.reason,
      })),
    };
  }

  async getVendorSummary(vendorUserId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const now = new Date();
    const vnNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const monthStartUtc = new Date(
      Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), 1, -7, 0, 0, 0),
    );

    const [openReceivables, payables, pendingLots, monthLots, payoutEntries, openSettlement] =
      await Promise.all([
        this.prisma.receivable.findMany({
          where: { creditorVendorId: vendor.id, recordStatus: DebtRecordStatus.OPEN },
        }),
        this.prisma.payable.findMany({
          where: { vendorId: vendor.id },
        }),
        this.prisma.collectionLot.findMany({
          where: { vendorId: vendor.id, status: CollectionLotStatus.PENDING_ELIGIBILITY },
          select: { goodsReceivedVnd: true },
        }),
        this.prisma.collectionLot.findMany({
          where: {
            vendorId: vendor.id,
            status: { not: CollectionLotStatus.PENDING_ELIGIBILITY },
            receivedAt: { gte: monthStartUtc, lte: now },
          },
          select: { commissionNetVnd: true },
        }),
        this.prisma.debtLedgerEntry.findMany({
          where: {
            debtType: DebtType.AP,
            payable: { vendorId: vendor.id },
            effectiveAt: { gte: monthStartUtc, lte: now },
            entryType: {
              in: [
                DebtLedgerEntryType.AP_PAYOUT_APPLIED,
                DebtLedgerEntryType.AP_PAYOUT_REVERSED,
              ],
            },
          },
          select: { entryType: true, signedAmountVnd: true },
        }),
        this.prisma.settlement.findFirst({
          where: {
            vendorId: vendor.id,
            status: { in: ['DRAFT', 'CALCULATED', 'UNDER_REVIEW', 'FINALIZED'] },
          },
          orderBy: { periodEnd: 'asc' },
          select: { periodEnd: true },
        }),
      ]);

    let vendorReceivableOutstanding = 0n;
    let overdueReceivable = 0n;
    for (const r of openReceivables) {
      vendorReceivableOutstanding += r.outstandingAmountVnd;
      if (computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, now) === 'OVERDUE') {
        overdueReceivable += r.outstandingAmountVnd;
      }
    }

    const pendingCollectionsGross = pendingLots.reduce(
      (sum, l) => sum + l.goodsReceivedVnd,
      0n,
    );
    const commissionWithheldThisMonth = monthLots.reduce(
      (sum, l) => sum + l.commissionNetVnd,
      0n,
    );

    let settlementPayableTotal = 0n;
    let pendingBalance = 0n;
    let heldNet = 0n;
    let availableNet = 0n;
    let finalizedUnpaidNet = 0n;
    let overduePayable = 0n;

    for (const p of payables) {
      settlementPayableTotal += p.outstandingAmountVnd;
      pendingBalance += p.pendingAmountVnd;
      heldNet += p.heldAmountVnd;
      availableNet += p.availableAmountVnd;
      finalizedUnpaidNet += p.finalizedUnpaidAmountVnd;
      if (p.outstandingAmountVnd > 0n && p.dueAt < now) {
        overduePayable += p.outstandingAmountVnd;
      }
    }

    const paidOutThisMonth = maxBigInt(
      0n,
      payoutEntries.reduce((sum, entry) => {
        if (entry.entryType === DebtLedgerEntryType.AP_PAYOUT_APPLIED) {
          return sum + absBigInt(entry.signedAmountVnd);
        }
        return sum - entry.signedAmountVnd;
      }, 0n),
    );

    return {
      vendorReceivableOutstanding,
      overdueReceivable,
      pendingCollectionsGross,
      heldNet,
      availableNet,
      finalizedUnpaidNet,
      settlementPayableTotal,
      paidOutThisMonth,
      commissionWithheldThisMonth,
      nextSettlementDate: openSettlement?.periodEnd.toISOString() ?? null,
      asOf: now.toISOString(),
      // Backward-compatible aliases
      totalUnpaid: settlementPayableTotal,
      pendingBalance,
      heldBalance: heldNet,
      availableBalance: availableNet,
      finalizedUnpaidBalance: finalizedUnpaidNet,
      overduePayable,
      paidThisMonth: paidOutThisMonth,
    };
  }

  async listVendorReceivables(vendorUserId: string, query: BuyerDebtQueryDto) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const now = new Date();
    const where: Record<string, unknown> = { creditorVendorId: vendor.id };
    if (query.status) where.recordStatus = query.status;
    if (query.vendorOrderId) where.vendorOrderId = query.vendorOrderId;

    const all = await this.prisma.receivable.findMany({
      where,
      orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'desc' }],
      include: {
        buyer: { select: { id: true, fullName: true, email: true } },
        vendorOrder: { select: { orderNumber: true } },
      },
    });

    const mapped = all
      .map((r) => ({
        id: r.id,
        buyerId: r.buyerId,
        buyerSummary: r.buyer,
        creditorVendorId: r.creditorVendorId,
        creditAccountId: r.creditAccountId,
        vendorOrderId: r.vendorOrderId,
        vendorOrderNumber: r.vendorOrder.orderNumber,
        acceptanceRef: r.acceptanceRef,
        paymentMode: r.paymentMode,
        originalAmountVnd: r.originalAmountVnd,
        paidAmountVnd: r.paidAmountVnd,
        outstandingAmountVnd: r.outstandingAmountVnd,
        disputedAmountVnd: r.disputedAmountVnd,
        recognizedAt: r.recognizedAt,
        dueAt: r.dueAt,
        originalDueAt: r.originalDueAt,
        recordStatus: r.recordStatus,
        dueStatus: computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, now),
        paymentStatus: computeReceivablePaymentStatus(
          r.originalAmountVnd,
          r.outstandingAmountVnd,
          r.recordStatus,
        ),
        version: r.version,
      }))
      .filter((dto) => {
        if (query.dueStatus && dto.dueStatus !== query.dueStatus) return false;
        if (query.paymentStatus && dto.paymentStatus !== query.paymentStatus) return false;
        return true;
      });

    const { page, limit, skip } = normalizePagination(query);
    return {
      items: mapped.slice(skip, skip + limit),
      total: mapped.length,
      page,
      limit,
      totalPages: Math.ceil(mapped.length / limit) || 1,
    };
  }

  async getVendorReceivableDetail(vendorUserId: string, receivableId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const receivable = await this.prisma.receivable.findUnique({
      where: { id: receivableId },
      include: {
        buyer: { select: { id: true, fullName: true, email: true, phone: true } },
        vendorOrder: { select: { id: true, orderNumber: true, parentOrderId: true, acceptedAt: true } },
        allocations: { include: { debtPayment: true }, orderBy: { createdAt: 'desc' } },
        adjustments: { orderBy: { createdAt: 'desc' } },
        extensionRequests: { orderBy: { createdAt: 'desc' } },
        dueDateHistory: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!receivable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải thu',
        HttpStatus.NOT_FOUND,
      );
    }
    if (receivable.creditorVendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập khoản phải thu của nhà cung cấp khác',
        HttpStatus.FORBIDDEN,
      );
    }

    return {
      ...receivable,
      dueStatus: computeDueStatus(
        receivable.outstandingAmountVnd,
        receivable.recordStatus,
        receivable.dueAt,
      ),
      paymentStatus: computeReceivablePaymentStatus(
        receivable.originalAmountVnd,
        receivable.outstandingAmountVnd,
        receivable.recordStatus,
      ),
    };
  }

  async getVendorCustomerSummary(vendorUserId: string, buyerId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const now = new Date();

    const [creditAccount, openReceivables] = await Promise.all([
      this.prisma.creditAccount.findUnique({
        where: { buyerId_vendorId: { buyerId, vendorId: vendor.id } },
        include: { activePolicyVersion: true },
      }),
      this.prisma.receivable.findMany({
        where: { buyerId, creditorVendorId: vendor.id, recordStatus: DebtRecordStatus.OPEN },
      }),
    ]);

    let reservedAmount = 0n;
    if (creditAccount) {
      const resAgg = await this.prisma.creditReservation.aggregate({
        where: {
          accountId: creditAccount.id,
          status: {
            in: [
              CreditReservationStatus.RESERVED,
              CreditReservationStatus.COMMITTED,
              CreditReservationStatus.PARTIALLY_CONSUMED,
            ],
          },
        },
        _sum: { remainingAmountVnd: true },
      });
      reservedAmount = resAgg._sum.remainingAmountVnd ?? 0n;
    }

    let outstandingAmount = 0n;
    let overdueAmount = 0n;
    for (const r of openReceivables) {
      outstandingAmount += r.outstandingAmountVnd;
      if (computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, now) === 'OVERDUE') {
        overdueAmount += r.outstandingAmountVnd;
      }
    }

    const creditLimit = creditAccount?.creditLimitVnd ?? 0n;
    const availableCredit = maxBigInt(0n, creditLimit - reservedAmount - outstandingAmount);

    return {
      vendorId: vendor.id,
      buyerId,
      creditLimit,
      availableCredit,
      outstandingAmount,
      reservedAmount,
      overdueAmount,
      status: creditAccount?.status ?? CreditAccountStatus.PENDING_ACCEPTANCE,
      asOf: now.toISOString(),
    };
  }

  async listVendorCollections(vendorUserId: string, query: VendorCollectionQueryDto = {}) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const { page, limit, skip } = normalizePagination(query);
    const where: Record<string, unknown> = { vendorId: vendor.id };
    if (query.status) where.status = query.status;
    if (query.vendorOrderId) where.vendorOrderId = query.vendorOrderId;

    const [total, items] = await Promise.all([
      this.prisma.collectionLot.count({ where }),
      this.prisma.collectionLot.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
        include: {
          vendorOrder: { select: { id: true, orderNumber: true, acceptedAt: true } },
          payable: {
            select: {
              id: true,
              outstandingAmountVnd: true,
              availableAmountVnd: true,
              heldAmountVnd: true,
              finalizedUnpaidAmountVnd: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async listVendorLedger(vendorUserId: string, query: VendorLedgerQueryDto) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const { page, limit, skip } = normalizePagination(query);
    const { fromDate, toDate } = parseDateRange(query.from, query.to);

    const where: Record<string, unknown> = {
      debtType: DebtType.AP,
      payable: { vendorId: vendor.id },
    };
    if (query.type) where.entryType = query.type;
    if (fromDate || toDate) {
      where.effectiveAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    }

    const [total, entries] = await Promise.all([
      this.prisma.debtLedgerEntry.count({ where }),
      this.prisma.debtLedgerEntry.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ effectiveAt: 'desc' }, { id: 'desc' }],
        include: {
          payable: { select: { vendorOrderId: true } },
        },
      }),
    ]);

    return {
      items: entries.map((e) => ({
        id: e.id,
        vendorOrderId: e.payable?.vendorOrderId ?? null,
        payableId: e.payableId,
        entryType: e.entryType,
        signedAmountVnd: e.signedAmountVnd,
        movementAmountVnd: e.movementAmountVnd,
        fromBucket: e.fromBucket,
        toBucket: e.toBucket,
        referenceType: e.referenceType,
        referenceId: e.referenceId,
        effectiveAt: e.effectiveAt,
        reason: e.reason,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async listVendorHolds(vendorUserId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const holds = await this.prisma.debtHold.findMany({
      where: { vendorId: vendor.id },
      orderBy: { createdAt: 'desc' },
      include: {
        payable: { select: { vendorOrderId: true } },
      },
    });
    return holds.map((h) => ({
      id: h.id,
      payableId: h.payableId,
      vendorOrderId: h.payable.vendorOrderId,
      disputeId: h.disputeId,
      heldAmountVnd: h.heldAmountVnd,
      remainingAmountVnd: h.remainingAmountVnd,
      sourceBucket: h.sourceBucket,
      settlementItemId: h.settlementItemId,
      status: h.status,
      reason: h.reason,
      resolutionRef: h.resolutionRef,
      createdAt: h.createdAt,
    }));
  }

  async listVendorPayables(vendorUserId: string, query: VendorPayableQueryDto) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const { fromDate, toDate } = parseDateRange(query.from, query.to);
    const where: Record<string, unknown> = { vendorId: vendor.id };
    if (fromDate || toDate) {
      where.recognizedAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    }

    const all = await this.prisma.payable.findMany({
      where,
      orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'desc' }],
      include: {
        vendorOrder: { select: { orderNumber: true } },
      },
    });

    const mapped = all
      .map((p) => this.mapPayable(p))
      .filter((dto) => (!query.status ? true : dto.status === query.status));

    const { page, limit, skip } = normalizePagination(query);
    const items = mapped.slice(skip, skip + limit);
    const total = mapped.length;

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async getVendorPayableDetail(vendorUserId: string, payableId: string) {
    const vendor = await this.requireVendorByUserId(vendorUserId);
    const payable = await this.prisma.payable.findUnique({
      where: { id: payableId },
      include: {
        vendorOrder: { select: { id: true, orderNumber: true, acceptedAt: true } },
        holds: { orderBy: { createdAt: 'desc' } },
        adjustments: { orderBy: { createdAt: 'desc' } },
        ledgerEntries: { orderBy: [{ effectiveAt: 'desc' }, { id: 'desc' }] },
      },
    });
    if (!payable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải trả',
        HttpStatus.NOT_FOUND,
      );
    }
    if (payable.vendorId !== vendor.id) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập khoản phải trả này',
        HttpStatus.FORBIDDEN,
      );
    }

    return {
      ...this.mapPayable(payable),
      orderSummary: payable.vendorOrder,
      holds: payable.holds,
      adjustments: payable.adjustments,
      ledgerEntries: payable.ledgerEntries,
    };
  }

  async getAdminSummary(asOfRaw?: string) {
    const asOf = asOfRaw ? new Date(asOfRaw) : new Date();
    if (Number.isNaN(asOf.getTime())) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Tham số asOf không hợp lệ',
        HttpStatus.BAD_REQUEST,
      );
    }

    const [
      openReceivables,
      payables,
      collectionLots,
      paidPayoutAgg,
      unknownPayoutCount,
      ledgerAlertCount,
      budget,
      reservationAgg,
    ] = await Promise.all([
      this.prisma.receivable.findMany({
        where: { recordStatus: DebtRecordStatus.OPEN },
      }),
      this.prisma.payable.findMany({
        where: { outstandingAmountVnd: { gt: 0n } },
      }),
      this.prisma.collectionLot.findMany({
        select: {
          status: true,
          goodsReceivedVnd: true,
          eligibleGrossVnd: true,
          commissionNetVnd: true,
        },
      }),
      this.prisma.vendorPayout.aggregate({
        where: { status: PayoutStatus.SUCCEEDED },
        _sum: { amountVnd: true },
      }),
      this.prisma.vendorPayout.count({
        where: { status: PayoutStatus.UNKNOWN },
      }),
      this.prisma.debtAuditEvent.count({
        where: { action: 'LEDGER_CONSISTENCY_ALERT' },
      }),
      this.prisma.creditBudget.findUnique({ where: { singletonKey: 'GLOBAL' } }),
      this.prisma.creditReservation.aggregate({
        where: {
          status: {
            in: [
              CreditReservationStatus.RESERVED,
              CreditReservationStatus.COMMITTED,
              CreditReservationStatus.PARTIALLY_CONSUMED,
            ],
          },
        },
        _sum: { remainingAmountVnd: true },
      }),
    ]);

    let monitoredVendorAR = 0n;
    let overdueVendorAR = 0n;
    for (const r of openReceivables) {
      monitoredVendorAR += r.outstandingAmountVnd;
      if (computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, asOf) === 'OVERDUE') {
        overdueVendorAR += r.outstandingAmountVnd;
      }
    }

    let settlementPayableTotal = 0n;
    let overdueSettlementPayable = 0n;
    let eligibleUnsettledNet = 0n;
    for (const p of payables) {
      settlementPayableTotal += p.outstandingAmountVnd;
      eligibleUnsettledNet += p.availableAmountVnd + p.finalizedUnpaidAmountVnd;
      if (p.dueAt < asOf) {
        overdueSettlementPayable += p.outstandingAmountVnd;
      }
    }

    let pendingCollectionsGross = 0n;
    let collectedGoodsGross = 0n;
    let commissionNet = 0n;
    for (const lot of collectionLots) {
      if (lot.status === CollectionLotStatus.PENDING_ELIGIBILITY) {
        pendingCollectionsGross += lot.goodsReceivedVnd;
      } else {
        collectedGoodsGross += lot.eligibleGrossVnd;
      }
      commissionNet += lot.commissionNetVnd;
    }

    const paidOutNet = paidPayoutAgg._sum.amountVnd ?? 0n;
    const reconciliationExceptions = unknownPayoutCount + ledgerAlertCount;

    const reservedCredit = reservationAgg._sum.remainingAmountVnd ?? 0n;
    const platformExposure = monitoredVendorAR + reservedCredit;
    const defaultBudget = BigInt(
      this.config.get<string>('DEFAULT_PLATFORM_CREDIT_BUDGET_VND') ?? '100000000',
    );
    const creditBudgetLimit = budget?.limitAmountVnd ?? defaultBudget;
    const creditBudgetAvailable = maxBigInt(0n, creditBudgetLimit - platformExposure);

    const projectedCashFlow = [7, 14, 30].map((days) => {
      const horizon = new Date(asOf.getTime() + days * 24 * 60 * 60 * 1000);
      const expectedCollections = openReceivables
        .filter((r) => r.dueAt <= horizon)
        .reduce((s, r) => s + r.outstandingAmountVnd, 0n);
      const expectedPayouts = payables
        .filter((p) => p.dueAt <= horizon)
        .reduce((s, p) => s + p.outstandingAmountVnd, 0n);
      return {
        period: `NEXT_${days}_DAYS`,
        expectedCollections,
        expectedPayouts,
        netForecast: expectedCollections - expectedPayouts,
      };
    });

    return {
      monitoredVendorAR,
      overdueVendorAR,
      pendingCollectionsGross,
      settlementPayableTotal,
      overdueSettlementPayable,
      eligibleUnsettledNet,
      collectedGoodsGross,
      paidOutNet,
      commissionNet,
      reconciliationExceptions,
      projectedCashFlow,
      asOf: asOf.toISOString(),
      // Backward-compatible aliases
      totalAR: monitoredVendorAR,
      totalAP: settlementPayableTotal,
      overdueAR: overdueVendorAR,
      overdueAP: overdueSettlementPayable,
      reservedCredit,
      platformExposure,
      creditBudgetLimit,
      creditBudgetAvailable,
    };
  }

  async getAdminAging(
    type: DebtType | 'VENDOR_AR' | 'SETTLEMENT_PAYABLE',
    asOfRaw?: string,
  ) {
    const asOf = asOfRaw ? new Date(asOfRaw) : new Date();
    if (Number.isNaN(asOf.getTime())) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Tham số asOf không hợp lệ',
        HttpStatus.BAD_REQUEST,
      );
    }

    const bucketTotals = new Map<AgingBucketKey, { amountVnd: bigint; count: number }>();
    for (const key of AGING_BUCKET_KEYS) {
      bucketTotals.set(key, { amountVnd: 0n, count: 0 });
    }

    let total = 0n;
    let overdue = 0n;

    const isAr = type === DebtType.AR || type === 'VENDOR_AR';
    if (isAr) {
      const receivables = await this.prisma.receivable.findMany({
        where: {
          recordStatus: DebtRecordStatus.OPEN,
          outstandingAmountVnd: { gt: 0n },
        },
        select: { dueAt: true, outstandingAmountVnd: true },
      });

      for (const r of receivables) {
        const key = classifyAgingBucket(r.dueAt, asOf);
        const entry = bucketTotals.get(key)!;
        entry.amountVnd += r.outstandingAmountVnd;
        entry.count += 1;
        total += r.outstandingAmountVnd;
        if (key !== 'NOT_DUE' && key !== 'DUE_TODAY') {
          overdue += r.outstandingAmountVnd;
        }
      }
    } else {
      const payables = await this.prisma.payable.findMany({
        where: { outstandingAmountVnd: { gt: 0n } },
        select: { dueAt: true, outstandingAmountVnd: true },
      });

      for (const p of payables) {
        const key = classifyAgingBucket(p.dueAt, asOf);
        const entry = bucketTotals.get(key)!;
        entry.amountVnd += p.outstandingAmountVnd;
        entry.count += 1;
        total += p.outstandingAmountVnd;
        if (key !== 'NOT_DUE' && key !== 'DUE_TODAY') {
          overdue += p.outstandingAmountVnd;
        }
      }
    }

    return {
      type,
      asOf: asOf.toISOString(),
      buckets: AGING_BUCKET_KEYS.map((key) => ({
        key,
        label: AGING_BUCKET_LABELS[key],
        amountVnd: bucketTotals.get(key)!.amountVnd,
        count: bucketTotals.get(key)!.count,
      })),
      total,
      overdue,
    };
  }

  async listAdminReceivables(query: AdminReceivableQueryDto) {
    const now = new Date();
    const where: Record<string, unknown> = {};
    if (query.buyerId) where.buyerId = query.buyerId;
    if (query.vendorId) where.creditorVendorId = query.vendorId;
    if (query.status) where.recordStatus = query.status;
    if (query.vendorOrderId) where.vendorOrderId = query.vendorOrderId;

    const all = await this.prisma.receivable.findMany({
      where,
      orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'desc' }],
      include: {
        buyer: { select: { id: true, fullName: true, email: true } },
        vendorOrder: { select: { orderNumber: true } },
      },
    });

    const mapped = all
      .map((r) => ({
        id: r.id,
        buyerId: r.buyerId,
        buyerSummary: r.buyer,
        creditorVendorId: r.creditorVendorId,
        vendorOrderId: r.vendorOrderId,
        vendorOrderNumber: r.vendorOrder.orderNumber,
        acceptanceRef: r.acceptanceRef,
        paymentMode: r.paymentMode,
        originalAmountVnd: r.originalAmountVnd,
        paidAmountVnd: r.paidAmountVnd,
        outstandingAmountVnd: r.outstandingAmountVnd,
        disputedAmountVnd: r.disputedAmountVnd,
        recognizedAt: r.recognizedAt,
        dueAt: r.dueAt,
        originalDueAt: r.originalDueAt,
        recordStatus: r.recordStatus,
        dueStatus: computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, now),
        paymentStatus: computeReceivablePaymentStatus(
          r.originalAmountVnd,
          r.outstandingAmountVnd,
          r.recordStatus,
        ),
        version: r.version,
      }))
      .filter((dto) => {
        if (query.dueStatus && dto.dueStatus !== query.dueStatus) return false;
        if (query.paymentStatus && dto.paymentStatus !== query.paymentStatus) return false;
        return true;
      });

    const { page, limit, skip } = normalizePagination(query);
    return {
      items: mapped.slice(skip, skip + limit),
      total: mapped.length,
      page,
      limit,
      totalPages: Math.ceil(mapped.length / limit) || 1,
    };
  }

  async getAdminReceivableDetail(id: string) {
    const receivable = await this.prisma.receivable.findUnique({
      where: { id },
      include: {
        buyer: { select: { id: true, fullName: true, email: true, phone: true } },
        vendorOrder: { select: { id: true, orderNumber: true, parentOrderId: true } },
        allocations: { include: { debtPayment: true } },
        adjustments: true,
        extensionRequests: true,
        dueDateHistory: true,
        ledgerEntries: { orderBy: [{ effectiveAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!receivable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải thu',
        HttpStatus.NOT_FOUND,
      );
    }
    return {
      ...receivable,
      dueStatus: computeDueStatus(
        receivable.outstandingAmountVnd,
        receivable.recordStatus,
        receivable.dueAt,
      ),
      paymentStatus: computeReceivablePaymentStatus(
        receivable.originalAmountVnd,
        receivable.outstandingAmountVnd,
        receivable.recordStatus,
      ),
    };
  }

  async listAdminPayables(query: AdminPayableQueryDto) {
    const { fromDate, toDate } = parseDateRange(query.from, query.to);
    const where: Record<string, unknown> = {};
    if (query.vendorId) where.vendorId = query.vendorId;
    if (query.vendorOrderId) where.vendorOrderId = query.vendorOrderId;
    if (fromDate || toDate) {
      where.recognizedAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    }

    const all = await this.prisma.payable.findMany({
      where,
      orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'desc' }],
      include: {
        vendor: { select: { id: true, displayName: true } },
        vendorOrder: { select: { orderNumber: true } },
      },
    });

    const mapped = all
      .map((p) => ({
        ...this.mapPayable(p),
        vendorId: p.vendorId,
        vendorSummary: p.vendor,
      }))
      .filter((dto) => (!query.status ? true : dto.status === query.status));

    const { page, limit, skip } = normalizePagination(query);
    return {
      items: mapped.slice(skip, skip + limit),
      total: mapped.length,
      page,
      limit,
      totalPages: Math.ceil(mapped.length / limit) || 1,
    };
  }

  async getAdminPayableDetail(id: string) {
    const payable = await this.prisma.payable.findUnique({
      where: { id },
      include: {
        vendor: { select: { id: true, displayName: true } },
        vendorOrder: { select: { id: true, orderNumber: true, parentOrderId: true } },
        holds: true,
        adjustments: true,
        settlementItems: true,
        ledgerEntries: { orderBy: [{ effectiveAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!payable) {
      throw new AppException(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Không tìm thấy khoản phải trả',
        HttpStatus.NOT_FOUND,
      );
    }
    return {
      ...this.mapPayable(payable),
      vendorSummary: payable.vendor,
      holds: payable.holds,
      adjustments: payable.adjustments,
      settlementItems: payable.settlementItems,
      ledgerEntries: payable.ledgerEntries,
    };
  }

  async listAdminHolds(query: AdminHoldQueryDto) {
    const { page, limit, skip } = normalizePagination(query);
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.vendorId) where.vendorId = query.vendorId;

    const [total, items] = await Promise.all([
      this.prisma.debtHold.count({ where }),
      this.prisma.debtHold.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          vendor: { select: { id: true, displayName: true } },
          payable: { select: { vendorOrderId: true, outstandingAmountVnd: true } },
        },
      }),
    ]);

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async exportDebts(
    type: DebtType,
    from?: string,
    to?: string,
    format: 'csv' | 'json' = 'csv',
  ) {
    const { fromDate, toDate } = parseDateRange(from, to);
    const dateFilter =
      fromDate || toDate
        ? {
            recognizedAt: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {};

    if (type === DebtType.AR) {
      const rows = await this.prisma.receivable.findMany({
        where: dateFilter,
        orderBy: { recognizedAt: 'desc' },
        include: { vendorOrder: { select: { orderNumber: true } } },
      });

      if (format === 'json') {
        return { format: 'json' as const, type, count: rows.length, items: rows };
      }

      const csv = buildCsv(
        [
          'receivableId',
          'buyerId',
          'vendorOrderId',
          'orderNumber',
          'paymentMode',
          'originalAmountVnd',
          'outstandingAmountVnd',
          'recognizedAt',
          'dueAt',
          'recordStatus',
        ],
        rows.map((r) => [
          r.id,
          r.buyerId,
          r.vendorOrderId,
          r.vendorOrder.orderNumber,
          r.paymentMode,
          r.originalAmountVnd.toString(),
          r.outstandingAmountVnd.toString(),
          r.recognizedAt.toISOString(),
          r.dueAt.toISOString(),
          r.recordStatus,
        ]),
      );
      return {
        format: 'csv' as const,
        filename: `ar-export-${new Date().toISOString().slice(0, 10)}.csv`,
        contentType: 'text/csv; charset=utf-8',
        csv,
      };
    }

    const rows = await this.prisma.payable.findMany({
      where: dateFilter,
      orderBy: { recognizedAt: 'desc' },
      include: { vendorOrder: { select: { orderNumber: true } } },
    });

    if (format === 'json') {
      return { format: 'json' as const, type, count: rows.length, items: rows };
    }

    const csv = buildCsv(
      [
        'payableId',
        'vendorId',
        'vendorOrderId',
        'orderNumber',
        'basisAmountVnd',
        'outstandingAmountVnd',
        'pendingAmountVnd',
        'heldAmountVnd',
        'availableAmountVnd',
        'finalizedUnpaidAmountVnd',
        'recognizedAt',
        'dueAt',
      ],
      rows.map((p) => [
        p.id,
        p.vendorId,
        p.vendorOrderId,
        p.vendorOrder.orderNumber,
        p.basisAmountVnd.toString(),
        p.outstandingAmountVnd.toString(),
        p.pendingAmountVnd.toString(),
        p.heldAmountVnd.toString(),
        p.availableAmountVnd.toString(),
        p.finalizedUnpaidAmountVnd.toString(),
        p.recognizedAt.toISOString(),
        p.dueAt.toISOString(),
      ]),
    );
    return {
      format: 'csv' as const,
      filename: `ap-export-${new Date().toISOString().slice(0, 10)}.csv`,
      contentType: 'text/csv; charset=utf-8',
      csv,
    };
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

  private mapPayable(p: {
    id: string;
    vendorId: string;
    vendorOrderId: string;
    acceptanceRef: string;
    contractVersionId: string;
    basisType: string;
    basisAmountVnd: bigint;
    originalAmountVnd: bigint;
    outstandingAmountVnd: bigint;
    pendingAmountVnd: bigint;
    heldAmountVnd: bigint;
    availableAmountVnd: bigint;
    finalizedUnpaidAmountVnd: bigint;
    recognizedAt: Date;
    eligibleAt: Date | null;
    dueAt: Date;
    version: number;
    vendorOrder?: { orderNumber: string };
  }) {
    const status = computePayableStatus(p);
    return {
      id: p.id,
      vendorId: p.vendorId,
      vendorOrderId: p.vendorOrderId,
      ...(p.vendorOrder?.orderNumber ? { vendorOrderNumber: p.vendorOrder.orderNumber } : {}),
      acceptanceRef: p.acceptanceRef,
      contractVersionId: p.contractVersionId,
      basisType: p.basisType,
      basisAmountVnd: p.basisAmountVnd,
      originalAmountVnd: p.originalAmountVnd,
      outstandingAmountVnd: p.outstandingAmountVnd,
      pendingAmountVnd: p.pendingAmountVnd,
      heldAmountVnd: p.heldAmountVnd,
      availableAmountVnd: p.availableAmountVnd,
      finalizedUnpaidAmountVnd: p.finalizedUnpaidAmountVnd,
      recognizedAt: p.recognizedAt,
      eligibleAt: p.eligibleAt,
      dueAt: p.dueAt,
      status,
      version: p.version,
      allowedActions: ['VIEW_DETAIL'],
    };
  }
}
