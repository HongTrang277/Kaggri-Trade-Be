import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import type { DebtPayment, Receivable } from '../../../generated/prisma/client.js';
import {
  CreditAccountStatus,
  CreditReservationStatus,
  DebtAllocationStatus,
  DebtCollectionStrategy,
  DebtLedgerEntryType,
  DebtPaymentMode,
  DebtPaymentPurpose,
  DebtPaymentStatus,
  DebtRecordStatus,
  DebtType,
  PaymentProviderCode,
} from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';
import {
  lockCreditAccounts,
  lockCreditBudget,
  lockReceivables,
  lockVendorOrders,
} from '../../debt-core/debt-lock.js';
import { SYSTEM_DEBT_ACTOR, type DebtActor } from '../debt.decorator.js';
import {
  absBigInt,
  computeDueStatus,
  computeReceivablePaymentStatus,
  DEBT_TRANSACTION_OPTIONS,
  enqueueDebtOutbox,
  maxBigInt,
  minBigInt,
  normalizePagination,
  recordDebtAudit,
  sha256Hex,
} from '../debt.helpers.js';
import type {
  BuyerDebtPaymentQueryDto,
  BuyerDebtQueryDto,
  CreateDebtPaymentDto,
  PreviewDebtPaymentDto,
} from '../dto/debt.dto.js';
import { DebtCollectionLotService } from './debt-collection-lot.service.js';
import { DebtLedgerService } from './debt-ledger.service.js';

export interface ComputedCollectionAllocation {
  receivableId: string;
  vendorOrderId: string;
  paymentMode: DebtPaymentMode;
  dueAt: Date;
  outstandingAmountVnd: bigint;
  collectableAmountVnd: bigint;
  allocatedAmountVnd: bigint;
  remainingAfterVnd: bigint;
}

const DEBT_PAYMENT_TTL_MS = 15 * 60 * 1000;

@Injectable()
export class DebtCollectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: DebtLedgerService,
    private readonly collectionLots: DebtCollectionLotService,
  ) {}

  async previewCollection(buyerId: string, dto: PreviewDebtPaymentDto) {
    return this.computeAllocationPlan(this.prisma, buyerId, dto);
  }

  async createDebtPayment(
    buyerId: string,
    idempotencyKey: string | undefined,
    dto: CreateDebtPaymentDto,
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
  ) {
    if (!idempotencyKey?.trim()) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Header Idempotency-Key là bắt buộc khi tạo phiên thanh toán công nợ',
        HttpStatus.BAD_REQUEST,
      );
    }
    const cleanKey = idempotencyKey.trim();
    const requestHash = sha256Hex({
      vendorId: dto.vendorId,
      quoteVersion: dto.quoteVersion ?? null,
      purpose: dto.purpose,
      strategy: dto.strategy,
      amountVnd: dto.amountVnd,
      receivableIds: dto.receivableIds ?? null,
      allocations: dto.allocations ?? null,
      provider: dto.provider ?? 'MOCK',
    });

    const existingOutside = await this.prisma.debtPayment.findUnique({
      where: { buyerId_idempotencyKey: { buyerId, idempotencyKey: cleanKey } },
      include: { allocations: { orderBy: { receivableId: 'asc' } } },
    });
    if (existingOutside) {
      if (existingOutside.requestHash !== requestHash) {
        throw new AppException(
          ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
          'Idempotency-Key đã được dùng cho yêu cầu thanh toán công nợ khác',
          HttpStatus.CONFLICT,
        );
      }
      return this.mapDebtPayment(existingOutside);
    }

    return this.prisma.$transaction(async (tx) => {
      const creditAccount = await tx.creditAccount.findUnique({
        where: {
          buyerId_vendorId: {
            buyerId,
            vendorId: dto.vendorId,
          },
        },
        select: { id: true },
      });

      const candidateIds = await this.resolveCandidateReceivableIdsForLock(tx, buyerId, dto);

      await lockCreditBudget(tx);
      if (creditAccount) {
        await lockCreditAccounts(tx, [creditAccount.id]);
      }
      if (candidateIds.length > 0) {
        await lockReceivables(tx, candidateIds);
      }

      const existing = await tx.debtPayment.findUnique({
        where: { buyerId_idempotencyKey: { buyerId, idempotencyKey: cleanKey } },
        include: { allocations: { orderBy: { receivableId: 'asc' } } },
      });
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new AppException(
            ErrorCode.IDEMPOTENCY_KEY_CONFLICT,
            'Idempotency-Key đã được dùng cho yêu cầu thanh toán công nợ khác',
            HttpStatus.CONFLICT,
          );
        }
        return this.mapDebtPayment(existing);
      }

      const plan = await this.computeAllocationPlan(tx, buyerId, dto);
      const provider =
        dto.provider === 'PAYOS' ? PaymentProviderCode.PAYOS : PaymentProviderCode.MOCK;
      const now = new Date();
      const expiresAt = new Date(now.getTime() + DEBT_PAYMENT_TTL_MS);
      const providerReference = `DEBT-${provider}-${randomUUID()}`;

      const created = await tx.debtPayment.create({
        data: {
          buyerId,
          vendorId: dto.vendorId,
          quoteVersion: dto.quoteVersion ?? plan.quoteVersion,
          purpose: dto.purpose,
          strategy: dto.strategy,
          provider,
          providerReference,
          idempotencyKey: cleanKey,
          requestHash,
          amountVnd: BigInt(dto.amountVnd),
          appliedAmountVnd: 0n,
          unappliedAmountVnd: 0n,
          status: DebtPaymentStatus.PENDING,
          checkoutUrl: provider === PaymentProviderCode.MOCK ? `/mock-debt-payments/${providerReference}` : null,
          expiresAt,
          allocations: {
            create: plan.allocations.map((item) => ({
              receivableId: item.receivableId,
              amountVnd: item.allocatedAmountVnd,
              status: DebtAllocationStatus.PENDING,
            })),
          },
        },
        include: { allocations: { orderBy: { receivableId: 'asc' } } },
      });

      await recordDebtAudit(tx, {
        actor,
        action: 'DEBT_PAYMENT_INITIATED',
        objectType: 'DEBT_PAYMENT',
        objectId: created.id,
        afterData: {
          purpose: created.purpose,
          strategy: created.strategy,
          amountVnd: created.amountVnd.toString(),
          allocations: created.allocations.map((a) => ({
            receivableId: a.receivableId,
            amountVnd: a.amountVnd.toString(),
          })),
        },
      });

      return this.mapDebtPayment(created);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async resolveDebtPayment(
    paymentId: string,
    outcome: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'REVERSED',
    actor: DebtActor = SYSTEM_DEBT_ACTOR,
    reason?: string,
    verification?: { provider: PaymentProviderCode; buyerId?: string | null; reference?: string; amountVnd?: number },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const prePayment = await tx.debtPayment.findUnique({
        where: { id: paymentId },
        include: { allocations: { orderBy: { receivableId: 'asc' } } },
      });
      if (!prePayment) {
        throw new AppException(
          ErrorCode.PAYMENT_NOT_FOUND,
          'Không tìm thấy giao dịch thu nợ',
          HttpStatus.NOT_FOUND,
        );
      }

      const creditAccounts = prePayment.vendorId
        ? await tx.creditAccount.findMany({
            where: {
              buyerId: prePayment.buyerId,
              vendorId: prePayment.vendorId,
            },
            select: { id: true },
          })
        : await tx.creditAccount.findMany({
            where: { buyerId: prePayment.buyerId },
            select: { id: true },
            orderBy: { id: 'asc' },
          });
      const receivableIds = Array.from(
        new Set(prePayment.allocations.map((a) => a.receivableId)),
      ).sort();
      const preReceivables =
        receivableIds.length > 0
          ? await tx.receivable.findMany({
              where: { id: { in: receivableIds } },
              select: { id: true, vendorOrderId: true },
            })
          : [];
      const vendorOrderIds = Array.from(
        new Set(preReceivables.map((r) => r.vendorOrderId)),
      ).sort();

      await lockCreditBudget(tx);
      if (creditAccounts.length > 0) {
        await lockCreditAccounts(
          tx,
          creditAccounts.map((a) => a.id),
        );
      }
      if (vendorOrderIds.length > 0) {
        await lockVendorOrders(tx, vendorOrderIds);
      }
      if (receivableIds.length > 0) {
        await lockReceivables(tx, receivableIds);
      }

      const payment = await tx.debtPayment.findUniqueOrThrow({
        where: { id: paymentId },
        include: { allocations: { orderBy: { receivableId: 'asc' } } },
      });
      if (verification?.buyerId && payment.buyerId !== verification.buyerId) {
        throw new AppException(ErrorCode.PAYMENT_NOT_FOUND, 'Không tìm thấy giao dịch thu nợ', HttpStatus.NOT_FOUND);
      }
      if (verification && (payment.provider !== verification.provider ||
        (verification.reference !== undefined && payment.providerReference !== verification.reference) ||
        (verification.amountVnd !== undefined && payment.amountVnd !== BigInt(verification.amountVnd)))) {
        throw new AppException(ErrorCode.INVALID_PAYMENT_TRANSITION, 'Thông tin xác nhận không khớp giao dịch', HttpStatus.CONFLICT);
      }

      if (outcome === 'SUCCEEDED') {
        if (payment.status === DebtPaymentStatus.SUCCEEDED) {
          return this.mapDebtPayment(payment);
        }
        if (
          payment.status !== DebtPaymentStatus.PENDING &&
          payment.status !== DebtPaymentStatus.UNKNOWN
        ) {
          throw new AppException(
            ErrorCode.INVALID_PAYMENT_TRANSITION,
            `Không thể xác nhận thành công từ trạng thái ${payment.status}`,
            HttpStatus.CONFLICT,
          );
        }

        const now = new Date();
        let totalApplied = 0n;
        let totalUnapplied = 0n;

        for (const alloc of payment.allocations) {
          if (alloc.status !== DebtAllocationStatus.PENDING) continue;
          const receivable = await tx.receivable.findUniqueOrThrow({
            where: { id: alloc.receivableId },
          });

          const applyAmount = minBigInt(alloc.amountVnd, receivable.outstandingAmountVnd);
          const excessAmount = alloc.amountVnd - applyAmount;

          if (applyAmount > 0n) {
            const newOutstanding = receivable.outstandingAmountVnd - applyAmount;
            await tx.receivable.update({
              where: { id: receivable.id },
              data: {
                paidAmountVnd: { increment: applyAmount },
                outstandingAmountVnd: newOutstanding,
                recordStatus:
                  newOutstanding === 0n ? DebtRecordStatus.CLOSED : DebtRecordStatus.OPEN,
                version: { increment: 1 },
              },
            });

            await this.ledger.appendEntry(tx, {
              debtType: DebtType.AR,
              receivableId: receivable.id,
              entryType: DebtLedgerEntryType.AR_PAYMENT_APPLIED,
              signedAmountVnd: -applyAmount,
              referenceType: 'DEBT_PAYMENT',
              referenceId: payment.id,
              idempotencyKey: `ar_pay:${payment.id}:${receivable.id}`,
              effectiveAt: now,
              createdByUserId: actor.userId,
              reason: reason ?? 'Thanh toán thu hồi công nợ Buyer thành công',
            });

            await this.ledger.verifyObligationLedgerConsistency(
              tx,
              DebtType.AR,
              receivable.id,
            );

            await tx.debtPaymentAllocation.update({
              where: { id: alloc.id },
              data: {
                amountVnd: applyAmount,
                status: DebtAllocationStatus.APPLIED,
              },
            });

            await this.collectionLots.recordVerifiedCollectionLot(tx, {
              debtPaymentAllocationId: alloc.id,
              debtPaymentId: payment.id,
              vendorId: receivable.creditorVendorId,
              buyerId: receivable.buyerId,
              vendorOrderId: receivable.vendorOrderId,
              goodsReceivedVnd: applyAmount,
              receivedAt: now,
              verifiedSourceRef: `debt_payment:${payment.id}:alloc:${alloc.id}`,
              acceptanceRef: receivable.acceptanceRef,
              actorUserId: actor.userId,
            });
          } else {
            await tx.debtPaymentAllocation.update({
              where: { id: alloc.id },
              data: { status: DebtAllocationStatus.RELEASED },
            });
          }

          totalApplied += applyAmount;
          totalUnapplied += excessAmount;
        }

        const updated = await tx.debtPayment.update({
          where: { id: payment.id },
          data: {
            status: DebtPaymentStatus.SUCCEEDED,
            appliedAmountVnd: totalApplied,
            unappliedAmountVnd: totalUnapplied,
            paidAt: now,
            failureReason: null,
            version: { increment: 1 },
          },
          include: { allocations: { orderBy: { receivableId: 'asc' } } },
        });

        await recordDebtAudit(tx, {
          actor,
          action: 'DEBT_PAYMENT_SUCCEEDED',
          objectType: 'DEBT_PAYMENT',
          objectId: payment.id,
          reason: reason ?? null,
          afterData: {
            appliedAmountVnd: totalApplied.toString(),
            unappliedAmountVnd: totalUnapplied.toString(),
          },
        });

        await enqueueDebtOutbox(tx, 'DebtPaymentSucceeded', payment.id, {
          debtPaymentId: payment.id,
          buyerId: payment.buyerId,
          appliedAmountVnd: totalApplied.toString(),
          unappliedAmountVnd: totalUnapplied.toString(),
          paidAt: now.toISOString(),
        });

        return this.mapDebtPayment(updated);
      }

      if (outcome === 'FAILED') {
        if (payment.status === DebtPaymentStatus.FAILED) {
          return this.mapDebtPayment(payment);
        }
        if (
          payment.status !== DebtPaymentStatus.PENDING &&
          payment.status !== DebtPaymentStatus.UNKNOWN
        ) {
          throw new AppException(
            ErrorCode.INVALID_PAYMENT_TRANSITION,
            `Không thể chuyển thất bại từ trạng thái ${payment.status}`,
            HttpStatus.CONFLICT,
          );
        }

        await tx.debtPaymentAllocation.updateMany({
          where: {
            debtPaymentId: payment.id,
            status: DebtAllocationStatus.PENDING,
          },
          data: { status: DebtAllocationStatus.RELEASED },
        });

        const updated = await tx.debtPayment.update({
          where: { id: payment.id },
          data: {
            status: DebtPaymentStatus.FAILED,
            failureReason: reason ?? 'PAYMENT_FAILED',
            version: { increment: 1 },
          },
          include: { allocations: { orderBy: { receivableId: 'asc' } } },
        });

        await recordDebtAudit(tx, {
          actor,
          action: 'DEBT_PAYMENT_FAILED',
          objectType: 'DEBT_PAYMENT',
          objectId: payment.id,
          reason: reason ?? 'PAYMENT_FAILED',
        });

        return this.mapDebtPayment(updated);
      }

      if (outcome === 'UNKNOWN') {
        if (payment.status === DebtPaymentStatus.UNKNOWN) {
          return this.mapDebtPayment(payment);
        }
        if (payment.status !== DebtPaymentStatus.PENDING) {
          throw new AppException(
            ErrorCode.INVALID_PAYMENT_TRANSITION,
            `Chỉ chuyển sang UNKNOWN từ trạng thái PENDING (hiện tại: ${payment.status})`,
            HttpStatus.CONFLICT,
          );
        }

        // Giữ nguyên allocations ở trạng thái PENDING để tránh tạo giao dịch thu trùng
        const updated = await tx.debtPayment.update({
          where: { id: payment.id },
          data: {
            status: DebtPaymentStatus.UNKNOWN,
            failureReason: reason ?? 'PROVIDER_STATUS_UNKNOWN',
            version: { increment: 1 },
          },
          include: { allocations: { orderBy: { receivableId: 'asc' } } },
        });

        await recordDebtAudit(tx, {
          actor,
          action: 'DEBT_PAYMENT_UNKNOWN',
          objectType: 'DEBT_PAYMENT',
          objectId: payment.id,
          reason: reason ?? 'PROVIDER_STATUS_UNKNOWN',
        });

        return this.mapDebtPayment(updated);
      }

      // REVERSED
      if (payment.status === DebtPaymentStatus.REVERSED) {
        return this.mapDebtPayment(payment);
      }
      if (payment.status !== DebtPaymentStatus.SUCCEEDED) {
        throw new AppException(
          ErrorCode.INVALID_PAYMENT_TRANSITION,
          `Chỉ có thể đảo giao dịch đã SUCCEEDED (hiện tại: ${payment.status})`,
          HttpStatus.CONFLICT,
        );
      }

      const now = new Date();
      for (const alloc of payment.allocations) {
        if (alloc.status !== DebtAllocationStatus.APPLIED) continue;

        const originalEntry = await tx.debtLedgerEntry.findUnique({
          where: { idempotencyKey: `ar_pay:${payment.id}:${alloc.receivableId}` },
        });

        await tx.receivable.update({
          where: { id: alloc.receivableId },
          data: {
            paidAmountVnd: { decrement: alloc.amountVnd },
            outstandingAmountVnd: { increment: alloc.amountVnd },
            recordStatus: DebtRecordStatus.OPEN,
            version: { increment: 1 },
          },
        });

        await this.ledger.appendEntry(tx, {
          debtType: DebtType.AR,
          receivableId: alloc.receivableId,
          entryType: DebtLedgerEntryType.AR_PAYMENT_REVERSED,
          signedAmountVnd: alloc.amountVnd,
          referenceType: 'DEBT_PAYMENT_REVERSAL',
          referenceId: payment.id,
          idempotencyKey: `ar_pay_rev:${payment.id}:${alloc.receivableId}`,
          effectiveAt: now,
          createdByUserId: actor.userId,
          reversalOfId: originalEntry?.id ?? null,
          reason: reason ?? 'Đảo giao dịch thu nợ Buyer',
        });

        await this.ledger.verifyObligationLedgerConsistency(
          tx,
          DebtType.AR,
          alloc.receivableId,
        );

        await tx.debtPaymentAllocation.update({
          where: { id: alloc.id },
          data: { status: DebtAllocationStatus.REVERSED },
        });
      }

      await this.collectionLots.flagReversedPaymentLots(tx, payment.id, now);
      const updated = await tx.debtPayment.update({
        where: { id: payment.id },
        data: {
          status: DebtPaymentStatus.REVERSED,
          failureReason: reason ?? 'PAYMENT_REVERSED',
          version: { increment: 1 },
        },
        include: { allocations: { orderBy: { receivableId: 'asc' } } },
      });

      await recordDebtAudit(tx, {
        actor,
        action: 'DEBT_PAYMENT_REVERSED',
        objectType: 'DEBT_PAYMENT',
        objectId: payment.id,
        reason: reason ?? 'PAYMENT_REVERSED',
      });

      await enqueueDebtOutbox(tx, 'DebtPaymentReversed', payment.id, {
        debtPaymentId: payment.id,
        buyerId: payment.buyerId,
        reversedAmountVnd: payment.appliedAmountVnd.toString(),
        reason: reason ?? 'PAYMENT_REVERSED',
      });

      return this.mapDebtPayment(updated);
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async getBuyerDebtsSummary(buyerId: string) {
    const now = new Date();
    const [creditAccounts, openReceivables] = await Promise.all([
      this.prisma.creditAccount.findMany({
        where: { buyerId },
        include: {
          vendor: { select: { id: true, displayName: true } },
          activePolicyVersion: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.receivable.findMany({
        where: { buyerId, recordStatus: DebtRecordStatus.OPEN },
        include: {
          creditorVendor: { select: { id: true, displayName: true } },
        },
      }),
    ]);

    const reservedByAccount = new Map<string, bigint>();
    if (creditAccounts.length > 0) {
      const groupedReservations = await this.prisma.creditReservation.groupBy({
        by: ['accountId'],
        where: {
          accountId: { in: creditAccounts.map((a) => a.id) },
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
      for (const row of groupedReservations) {
        reservedByAccount.set(row.accountId, row._sum.remainingAmountVnd ?? 0n);
      }
    }

    const vendorMap = new Map<
      string,
      {
        vendorId: string;
        vendorName: string | null;
        creditLimit: bigint;
        availableCredit: bigint;
        outstandingAmount: bigint;
        reservedAmount: bigint;
        overdueAmount: bigint;
        status: string;
      }
    >();

    for (const acc of creditAccounts) {
      const reserved = reservedByAccount.get(acc.id) ?? 0n;
      vendorMap.set(acc.vendorId, {
        vendorId: acc.vendorId,
        vendorName: acc.vendor.displayName,
        creditLimit: acc.creditLimitVnd,
        availableCredit: maxBigInt(0n, acc.creditLimitVnd - reserved),
        outstandingAmount: 0n,
        reservedAmount: reserved,
        overdueAmount: 0n,
        status: acc.status,
      });
    }

    let totalOutstanding = 0n;
    let totalOverdue = 0n;
    let dueNowAmount = 0n;

    for (const r of openReceivables) {
      totalOutstanding += r.outstandingAmountVnd;
      const dueStatus = computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, now);
      const isOverdue = dueStatus === 'OVERDUE';
      if (isOverdue) {
        totalOverdue += r.outstandingAmountVnd;
        dueNowAmount += r.outstandingAmountVnd;
      } else if (dueStatus === 'DUE_TODAY') {
        dueNowAmount += r.outstandingAmountVnd;
      }

      const existingVendor = vendorMap.get(r.creditorVendorId);
      if (existingVendor) {
        existingVendor.outstandingAmount += r.outstandingAmountVnd;
        if (isOverdue) {
          existingVendor.overdueAmount += r.outstandingAmountVnd;
        }
        existingVendor.availableCredit = maxBigInt(
          0n,
          existingVendor.creditLimit -
            existingVendor.reservedAmount -
            existingVendor.outstandingAmount,
        );
      } else {
        vendorMap.set(r.creditorVendorId, {
          vendorId: r.creditorVendorId,
          vendorName: r.creditorVendor.displayName,
          creditLimit: 0n,
          availableCredit: 0n,
          outstandingAmount: r.outstandingAmountVnd,
          reservedAmount: 0n,
          overdueAmount: isOverdue ? r.outstandingAmountVnd : 0n,
          status: CreditAccountStatus.PENDING_ACCEPTANCE,
        });
      }
    }

    // Tính số đã thanh toán trong tháng hiện tại (theo UTC+7)
    const vnNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const monthStartUtc = new Date(
      Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), 1, -7, 0, 0, 0),
    );
    const monthEntries = await this.prisma.debtLedgerEntry.findMany({
      where: {
        debtType: DebtType.AR,
        receivable: { buyerId },
        effectiveAt: { gte: monthStartUtc, lte: now },
        entryType: {
          in: [
            DebtLedgerEntryType.AR_PAYMENT_APPLIED,
            DebtLedgerEntryType.AR_PAYMENT_REVERSED,
          ],
        },
      },
      select: { entryType: true, signedAmountVnd: true },
    });

    const paidThisMonth = monthEntries.reduce((sum, entry) => {
      if (entry.entryType === DebtLedgerEntryType.AR_PAYMENT_APPLIED) {
        return sum + absBigInt(entry.signedAmountVnd);
      }
      return sum - entry.signedAmountVnd;
    }, 0n);

    const byVendor = Array.from(vendorMap.values());
    const totalCreditLimit = byVendor.reduce((sum, v) => sum + v.creditLimit, 0n);
    const totalReserved = byVendor.reduce((sum, v) => sum + v.reservedAmount, 0n);
    const totalAvailableCredit = byVendor.reduce((sum, v) => sum + v.availableCredit, 0n);

    return {
      totalOutstanding,
      totalOverdue,
      byVendor,
      creditLimit: totalCreditLimit,
      reservedAmount: totalReserved,
      outstandingAmount: totalOutstanding,
      availableCredit: totalAvailableCredit,
      overdueAmount: totalOverdue,
      dueNowAmount,
      paidThisMonth: maxBigInt(0n, paidThisMonth),
      asOf: now.toISOString(),
    };
  }

  async listBuyerDebts(buyerId: string, query: BuyerDebtQueryDto) {
    const now = new Date();
    const where: Record<string, unknown> = { buyerId };
    if (query.status) where.recordStatus = query.status;
    if (query.vendorOrderId) where.vendorOrderId = query.vendorOrderId;
    if (query.vendorId) where.creditorVendorId = query.vendorId;

    const all = await this.prisma.receivable.findMany({
      where,
      orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'asc' }, { id: 'asc' }],
      include: {
        vendorOrder: {
          select: {
            id: true,
            orderNumber: true,
            parentOrderId: true,
            merchandiseSubtotalVnd: true,
            acceptedGoodsAmountVnd: true,
          },
        },
      },
    });

    const pendingMap = await this.getPendingAllocationMap(
      this.prisma,
      all.map((r) => r.id),
    );

    const mapped = all
      .map((r) => this.mapReceivable(r, pendingMap.get(r.id) ?? 0n, now))
      .filter((dto) => {
        if (query.dueStatus && dto.dueStatus !== query.dueStatus) return false;
        if (query.paymentStatus && dto.paymentStatus !== query.paymentStatus) return false;
        return true;
      });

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

  async getBuyerDebtDetail(buyerId: string, receivableId: string) {
    const receivable = await this.prisma.receivable.findUnique({
      where: { id: receivableId },
      include: {
        vendorOrder: {
          select: {
            id: true,
            orderNumber: true,
            parentOrderId: true,
            merchandiseSubtotalVnd: true,
            acceptedGoodsAmountVnd: true,
            acceptedAt: true,
          },
        },
        allocations: {
          include: {
            debtPayment: {
              select: {
                id: true,
                status: true,
                amountVnd: true,
                paidAt: true,
                provider: true,
                providerReference: true,
                createdAt: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
        adjustments: { orderBy: { createdAt: 'desc' } },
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
    if (receivable.buyerId !== buyerId) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập khoản phải thu này',
        HttpStatus.FORBIDDEN,
      );
    }

    const pendingMap = await this.getPendingAllocationMap(this.prisma, [receivable.id]);
    const base = this.mapReceivable(receivable, pendingMap.get(receivable.id) ?? 0n);

    const pendingAlloc = receivable.allocations.find(
      (a) => a.status === DebtAllocationStatus.PENDING,
    );

    return {
      ...base,
      orderSummary: receivable.vendorOrder,
      appliedPayments: receivable.allocations
        .filter((a) => a.status === DebtAllocationStatus.APPLIED)
        .map((a) => ({
          allocationId: a.id,
          debtPaymentId: a.debtPaymentId,
          amountVnd: a.amountVnd,
          status: a.status,
          paidAt: a.debtPayment.paidAt,
          provider: a.debtPayment.provider,
          providerReference: a.debtPayment.providerReference,
        })),
      adjustments: receivable.adjustments.map((adj) => ({
        id: adj.id,
        decisionRef: adj.decisionRef,
        reasonCode: adj.reasonCode,
        signedAmountVnd: adj.signedAmountVnd,
        responsibility: adj.responsibility,
        reason: adj.reason,
        status: adj.status,
        appliedAt: adj.appliedAt,
      })),
      dueHistory: receivable.dueDateHistory,
      pendingPayment: pendingAlloc
        ? {
            debtPaymentId: pendingAlloc.debtPayment.id,
            status: pendingAlloc.debtPayment.status,
            amountVnd: pendingAlloc.amountVnd,
            createdAt: pendingAlloc.debtPayment.createdAt,
          }
        : null,
    };
  }

  async listBuyerDebtPayments(buyerId: string, query: BuyerDebtPaymentQueryDto = {}) {
    const { page, limit, skip } = normalizePagination(query);
    const where: Record<string, unknown> = { buyerId };
    if (query.status) where.status = query.status;

    const [total, items] = await Promise.all([
      this.prisma.debtPayment.count({ where }),
      this.prisma.debtPayment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { allocations: { orderBy: { receivableId: 'asc' } } },
      }),
    ]);

    return {
      items: items.map((p) => this.mapDebtPayment(p)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async getBuyerDebtPaymentDetail(buyerId: string, paymentId: string) {
    const payment = await this.prisma.debtPayment.findUnique({
      where: { id: paymentId },
      include: { allocations: { orderBy: { receivableId: 'asc' } } },
    });
    if (!payment) {
      throw new AppException(
        ErrorCode.PAYMENT_NOT_FOUND,
        'Không tìm thấy giao dịch thu nợ',
        HttpStatus.NOT_FOUND,
      );
    }
    if (payment.buyerId !== buyerId) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Bạn không có quyền truy cập giao dịch thu nợ này',
        HttpStatus.FORBIDDEN,
      );
    }
    return this.mapDebtPayment(payment);
  }

  private async resolveCandidateReceivableIdsForLock(
    tx: PrismaTransactionClient,
    buyerId: string,
    dto: PreviewDebtPaymentDto,
  ): Promise<string[]> {
    if (dto.allocations?.length) {
      return Array.from(new Set(dto.allocations.map((a) => a.receivableId))).sort();
    }
    if (dto.receivableIds?.length) {
      return Array.from(new Set(dto.receivableIds)).sort();
    }
    const open = await tx.receivable.findMany({
      where: {
        buyerId,
        creditorVendorId: dto.vendorId,
        recordStatus: DebtRecordStatus.OPEN,
        outstandingAmountVnd: { gt: 0n },
        ...(dto.purpose === DebtPaymentPurpose.RECEIPT_BALANCE
          ? { paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT }
          : {}),
      },
      select: { id: true },
      orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'asc' }, { id: 'asc' }],
    });
    return open.map((r) => r.id).sort();
  }

  private async computeAllocationPlan(
    client: PrismaService | PrismaTransactionClient,
    buyerId: string,
    dto: PreviewDebtPaymentDto,
  ) {
    if (!Number.isSafeInteger(dto.amountVnd) || dto.amountVnd <= 0) {
      throw new AppException(
        ErrorCode.INVALID_AMOUNT,
        'Số tiền thanh toán phải lớn hơn 0',
        HttpStatus.BAD_REQUEST,
      );
    }
    const requestedAmount = BigInt(dto.amountVnd);
    const now = Date.now();
    const expiresAt = dto.quoteVersion
      ? Number(/^QV-(\d+)-[0-9a-f]{64}$/.exec(dto.quoteVersion)?.[1])
      : now + DEBT_PAYMENT_TTL_MS;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + DEBT_PAYMENT_TTL_MS) {
      throw new AppException(ErrorCode.QUOTE_EXPIRED, 'Báo giá phân bổ đã hết hạn, vui lòng xem trước lại', HttpStatus.CONFLICT);
    }

    let targets: Receivable[] = [];
    let explicitMap: Map<string, bigint> | null = null;

    if (dto.strategy === DebtCollectionStrategy.SELECTED) {
      if (dto.allocations?.length && dto.receivableIds?.length) {
        const allocIds = new Set(dto.allocations.map((a) => a.receivableId));
        const recIds = new Set(dto.receivableIds);
        if (
          allocIds.size !== recIds.size ||
          [...allocIds].some((id) => !recIds.has(id))
        ) {
          throw new AppException(
            ErrorCode.VALIDATION_ERROR,
            'receivableIds và allocations bị mâu thuẫn',
            HttpStatus.BAD_REQUEST,
          );
        }
      }

      if (dto.allocations?.length) {
        explicitMap = new Map();
        let sumExplicit = 0n;
        for (const item of dto.allocations) {
          if (explicitMap.has(item.receivableId)) {
            throw new AppException(
              ErrorCode.VALIDATION_ERROR,
              'Trùng receivableId trong danh sách phân bổ',
              HttpStatus.BAD_REQUEST,
            );
          }
          const amt = BigInt(item.amountVnd);
          if (amt <= 0n) {
            throw new AppException(
              ErrorCode.INVALID_AMOUNT,
              'Số tiền phân bổ từng khoản phải lớn hơn 0',
              HttpStatus.BAD_REQUEST,
            );
          }
          explicitMap.set(item.receivableId, amt);
          sumExplicit += amt;
        }
        if (sumExplicit !== requestedAmount) {
          throw new AppException(
            ErrorCode.INVALID_AMOUNT,
            'Tổng số tiền phân bổ phải bằng amountVnd',
            HttpStatus.BAD_REQUEST,
          );
        }
      }

      const selectedIds = dto.allocations?.length
        ? dto.allocations.map((a) => a.receivableId)
        : (dto.receivableIds ?? []);
      if (selectedIds.length === 0) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Chiến lược SELECTED yêu cầu receivableIds hoặc allocations',
          HttpStatus.BAD_REQUEST,
        );
      }

      const fetched = await client.receivable.findMany({
        where: { id: { in: selectedIds } },
      });
      const byId = new Map(fetched.map((r) => [r.id, r]));

      for (const id of selectedIds) {
        const rec = byId.get(id);
        if (!rec) {
          throw new AppException(
            ErrorCode.RESOURCE_NOT_FOUND,
            `Không tìm thấy khoản phải thu ${id}`,
            HttpStatus.NOT_FOUND,
          );
        }
        if (rec.buyerId !== buyerId) {
          throw new AppException(
            ErrorCode.FORBIDDEN,
            'Bạn không có quyền thanh toán khoản phải thu này',
            HttpStatus.FORBIDDEN,
          );
        }
        if (rec.creditorVendorId !== dto.vendorId) {
          throw new AppException(
            ErrorCode.CROSS_VENDOR_REPAYMENT_UNSUPPORTED,
            'Không hỗ trợ thanh toán công nợ chéo nhiều nhà cung cấp trong cùng một giao dịch',
            HttpStatus.UNPROCESSABLE_ENTITY,
          );
        }
        if (rec.recordStatus !== DebtRecordStatus.OPEN || rec.outstandingAmountVnd <= 0n) {
          throw new AppException(
            ErrorCode.INVALID_TRANSITION,
            `Khoản phải thu ${id} không còn mở để thu`,
            HttpStatus.CONFLICT,
          );
        }
        if (
          dto.purpose === DebtPaymentPurpose.RECEIPT_BALANCE &&
          rec.paymentMode !== DebtPaymentMode.DEPOSIT_ON_RECEIPT
        ) {
          throw new AppException(
            ErrorCode.INVALID_MODE,
            'Mục đích RECEIPT_BALANCE chỉ áp dụng cho đơn DEPOSIT_ON_RECEIPT',
            HttpStatus.CONFLICT,
          );
        }
        targets.push(rec);
      }

      if (!explicitMap) {
        targets.sort(
          (a, b) =>
            a.dueAt.getTime() - b.dueAt.getTime() ||
            a.recognizedAt.getTime() - b.recognizedAt.getTime() ||
            a.id.localeCompare(b.id),
        );
      }
    } else {
      if (dto.allocations?.length) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Chiến lược AUTO không nhận danh sách allocations thủ công',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (dto.receivableIds?.length) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Chiến lược AUTO không nhận receivableIds thủ công',
          HttpStatus.BAD_REQUEST,
        );
      }

      targets = await client.receivable.findMany({
        where: {
          buyerId,
          creditorVendorId: dto.vendorId,
          recordStatus: DebtRecordStatus.OPEN,
          outstandingAmountVnd: { gt: 0n },
          ...(dto.purpose === DebtPaymentPurpose.RECEIPT_BALANCE
            ? { paymentMode: DebtPaymentMode.DEPOSIT_ON_RECEIPT }
            : {}),
        },
        orderBy: [{ dueAt: 'asc' }, { recognizedAt: 'asc' }, { id: 'asc' }],
      });

      if (targets.length === 0) {
        throw new AppException(
          dto.purpose === DebtPaymentPurpose.RECEIPT_BALANCE
            ? ErrorCode.NOT_ACCEPTED
            : ErrorCode.INSUFFICIENT_COLLECTABLE,
          dto.purpose === DebtPaymentPurpose.RECEIPT_BALANCE
            ? 'Không có khoản phải thu nhận hàng trả cọc đã nghiệm thu để thanh toán'
            : 'Không có khoản phải thu khả dụng để thanh toán',
          HttpStatus.CONFLICT,
        );
      }
    }

    const pendingMap = await this.getPendingAllocationMap(
      client,
      targets.map((t) => t.id),
    );

    let totalCollectableVnd = 0n;
    const collectableById = new Map<string, bigint>();
    for (const r of targets) {
      const pending = pendingMap.get(r.id) ?? 0n;
      const collectable = maxBigInt(0n, r.outstandingAmountVnd - pending);
      collectableById.set(r.id, collectable);
      totalCollectableVnd += collectable;
    }

    if (requestedAmount > totalCollectableVnd) {
      throw new AppException(
        ErrorCode.INSUFFICIENT_COLLECTABLE,
        `Số tiền thanh toán (${requestedAmount}) vượt quá số có thể thu (${totalCollectableVnd})`,
        HttpStatus.CONFLICT,
        {
          requestedAmountVnd: requestedAmount.toString(),
          totalCollectableVnd: totalCollectableVnd.toString(),
        },
      );
    }

    const allocations: ComputedCollectionAllocation[] = [];
    let remaining = requestedAmount;

    for (const r of targets) {
      const collectable = collectableById.get(r.id) ?? 0n;
      const desired = explicitMap ? (explicitMap.get(r.id) ?? 0n) : minBigInt(remaining, collectable);

      if (explicitMap && desired > collectable) {
        throw new AppException(
          ErrorCode.INSUFFICIENT_COLLECTABLE,
          `Số tiền phân bổ (${desired}) cho khoản nợ ${r.id} vượt quá số có thể thu (${collectable})`,
          HttpStatus.CONFLICT,
        );
      }

      if (desired > 0n) {
        allocations.push({
          receivableId: r.id,
          vendorOrderId: r.vendorOrderId,
          paymentMode: r.paymentMode,
          dueAt: r.dueAt,
          outstandingAmountVnd: r.outstandingAmountVnd,
          collectableAmountVnd: collectable,
          allocatedAmountVnd: desired,
          remainingAfterVnd: collectable - desired,
        });
        remaining -= desired;
      }
      if (remaining === 0n && !explicitMap) break;
    }

    const totalAllocatedVnd = allocations.reduce(
      (sum, item) => sum + item.allocatedAmountVnd,
      0n,
    );

    const quoteVersion =
      `QV-${expiresAt}-${sha256Hex({
        expiresAt,
        buyerId,
        vendorId: dto.vendorId,
        purpose: dto.purpose,
        strategy: dto.strategy,
        amountVnd: dto.amountVnd,
        allocations: allocations.map((a) => ({
          id: a.receivableId,
          amt: a.allocatedAmountVnd,
          collectable: a.collectableAmountVnd,
          dueAt: a.dueAt.toISOString(),
        })),
      })}`;
    if (dto.quoteVersion && dto.quoteVersion !== quoteVersion) {
      throw new AppException(ErrorCode.SNAPSHOT_CHANGED, 'Phân bổ đã thay đổi, vui lòng xem trước lại', HttpStatus.CONFLICT);
    }

    return {
      vendorId: dto.vendorId,
      quoteVersion,
      expiresAt: new Date(expiresAt).toISOString(),
      purpose: dto.purpose,
      strategy: dto.strategy,
      requestedAmountVnd: requestedAmount,
      amountVnd: requestedAmount,
      totalAllocatedVnd,
      totalCollectableVnd,
      remainingAfterVnd: totalCollectableVnd - totalAllocatedVnd,
      allocations,
    };
  }

  private async getPendingAllocationMap(
    client: PrismaService | PrismaTransactionClient,
    receivableIds: string[],
  ): Promise<Map<string, bigint>> {
    const map = new Map<string, bigint>();
    if (receivableIds.length === 0) return map;

    const grouped = await client.debtPaymentAllocation.groupBy({
      by: ['receivableId'],
      where: {
        receivableId: { in: receivableIds },
        status: DebtAllocationStatus.PENDING,
        debtPayment: {
          status: { in: [DebtPaymentStatus.PENDING, DebtPaymentStatus.UNKNOWN] },
        },
      },
      _sum: { amountVnd: true },
    });

    for (const row of grouped) {
      map.set(row.receivableId, row._sum.amountVnd ?? 0n);
    }
    return map;
  }

  private mapReceivable(
    r: Receivable & { vendorOrder?: { orderNumber?: string; parentOrderId?: string } },
    pendingVnd: bigint,
    asOf: Date = new Date(),
  ) {
    const collectableAmountVnd =
      r.recordStatus === DebtRecordStatus.OPEN
        ? maxBigInt(0n, r.outstandingAmountVnd - pendingVnd)
        : 0n;
    const dueStatus = computeDueStatus(r.outstandingAmountVnd, r.recordStatus, r.dueAt, asOf);
    const paymentStatus = computeReceivablePaymentStatus(
      r.originalAmountVnd,
      r.outstandingAmountVnd,
      r.recordStatus,
    );
    const allowedActions: string[] = ['VIEW_DETAIL'];
    if (collectableAmountVnd > 0n) {
      allowedActions.push(
        r.paymentMode === DebtPaymentMode.DEPOSIT_ON_RECEIPT
          ? 'PAY_RECEIPT_BALANCE'
          : 'PAY_DEBT',
      );
    }
    if (r.recordStatus === DebtRecordStatus.OPEN && r.outstandingAmountVnd > 0n) {
      allowedActions.push('REQUEST_EXTENSION');
    }

    return {
      id: r.id,
      buyerId: r.buyerId,
      creditorVendorId: r.creditorVendorId,
      vendorOrderId: r.vendorOrderId,
      ...(r.vendorOrder?.orderNumber ? { vendorOrderNumber: r.vendorOrder.orderNumber } : {}),
      acceptanceRef: r.acceptanceRef,
      policyVersionId: r.policyVersionId,
      paymentMode: r.paymentMode,
      originalAmountVnd: r.originalAmountVnd,
      paidAmountVnd: r.paidAmountVnd,
      outstandingAmountVnd: r.outstandingAmountVnd,
      disputedAmountVnd: r.disputedAmountVnd,
      collectableAmountVnd,
      recognizedAt: r.recognizedAt,
      dueAt: r.dueAt,
      originalDueAt: r.originalDueAt,
      paymentStatus,
      dueStatus,
      recordStatus: r.recordStatus,
      version: r.version,
      allowedActions,
    };
  }

  private mapDebtPayment(
    payment: DebtPayment & {
      allocations?: Array<{
        id: string;
        receivableId: string;
        amountVnd: bigint;
        status: DebtAllocationStatus;
      }>;
    },
  ) {
    const allowedActions: string[] = ['VIEW_PAYMENT'];
    if (
      payment.status === DebtPaymentStatus.PENDING ||
      payment.status === DebtPaymentStatus.UNKNOWN
    ) {
      allowedActions.push('POLL_STATUS');
    }

    return {
      id: payment.id,
      buyerId: payment.buyerId,
      vendorId: payment.vendorId,
      quoteVersion: payment.quoteVersion,
      purpose: payment.purpose,
      strategy: payment.strategy,
      provider: payment.provider,
      providerReference: payment.providerReference,
      amountVnd: payment.amountVnd,
      appliedAmountVnd: payment.appliedAmountVnd,
      unappliedAmountVnd: payment.unappliedAmountVnd,
      currency: payment.currency,
      status: payment.status,
      checkoutUrl: payment.checkoutUrl,
      failureReason: payment.failureReason,
      expiresAt: payment.expiresAt,
      paidAt: payment.paidAt,
      version: payment.version,
      createdAt: payment.createdAt,
      updatedAt: payment.updatedAt,
      allocations: (payment.allocations ?? []).map((a) => ({
        id: a.id,
        receivableId: a.receivableId,
        amountVnd: a.amountVnd,
        status: a.status,
      })),
      allowedActions,
    };
  }
}
