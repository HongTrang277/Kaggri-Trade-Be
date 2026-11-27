import {
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma.service.js';
import {
  CreditReservationStatus,
  DebtRecordStatus,
  DebtType,
  PaymentAttemptStatus,
  PaymentStatus,
  PaymentSummaryStatus,
} from '../../../generated/prisma/enums.js';
import { CreditReservationService } from '../../debt-core/credit-reservation.service.js';
import { lockCreditAccounts, lockCreditBudget } from '../../debt-core/debt-lock.js';
import { SYSTEM_DEBT_ACTOR } from '../debt.decorator.js';
import { DEBT_TRANSACTION_OPTIONS, recordDebtAudit } from '../debt.helpers.js';
import { DebtLedgerService } from './debt-ledger.service.js';

/**
 * Tác vụ định kỳ cho công nợ:
 * 1) Giải phóng các CreditReservation ở trạng thái RESERVED đã hết hạn.
 * 2) Đối chiếu nhất quán sổ cái (AR/AP ledger vs cached balances) và ghi cảnh báo nếu lệch.
 * Tắt khi DEBT_SWEEP_INTERVAL_SECONDS <= 0 (mặc định 0 trong NODE_ENV=test).
 */
@Injectable()
export class DebtJobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DebtJobsService.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly ledger: DebtLedgerService,
    @Optional() private readonly creditReservation?: CreditReservationService,
  ) {}

  onApplicationBootstrap(): void {
    const intervalSeconds = Number(
      this.config.get<string>('DEBT_SWEEP_INTERVAL_SECONDS') ?? 60,
    );
    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return;
    this.timer = setInterval(() => void this.sweep(), intervalSeconds * 1000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.expireStaleReservations();
      await this.verifyOpenObligationConsistency();
    } catch (error) {
      this.logger.error(
        `Lỗi job quét công nợ: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  async expireStaleReservations(now: Date = new Date()): Promise<number> {
    if (this.creditReservation) {
      return this.creditReservation.expireStaleReservations(now);
    }

    const expiredCandidates = await this.prisma.creditReservation.findMany({
      where: {
        status: CreditReservationStatus.RESERVED,
        expiresAt: { lte: now },
        vendorOrder: {
          parentOrder: {
            paymentStatus: {
              notIn: [PaymentStatus.SUCCEEDED, PaymentStatus.PARTIALLY_PAID],
            },
            OR: [
              { payment: { is: null } },
              {
                payment: {
                  is: {
                    status: { not: PaymentSummaryStatus.PENDING },
                    attempts: { none: { status: PaymentAttemptStatus.PENDING } },
                  },
                },
              },
            ],
          },
        },
      },
      select: { id: true, accountId: true },
      orderBy: [{ accountId: 'asc' }, { id: 'asc' }],
      take: 100,
    });

    if (expiredCandidates.length === 0) return 0;

    return this.prisma.$transaction(async (tx) => {
      const accountIds = Array.from(new Set(expiredCandidates.map((c) => c.accountId))).sort();
      await lockCreditBudget(tx);
      if (accountIds.length > 0) {
        await lockCreditAccounts(tx, accountIds);
      }

      const result = await tx.creditReservation.updateMany({
        where: {
          id: { in: expiredCandidates.map((c) => c.id) },
          status: CreditReservationStatus.RESERVED,
          expiresAt: { lte: now },
        },
        data: {
          status: CreditReservationStatus.EXPIRED,
          remainingAmountVnd: 0n,
          releasedAt: now,
        },
      });

      return result.count;
    }, DEBT_TRANSACTION_OPTIONS);
  }

  async verifyOpenObligationConsistency(): Promise<{ checked: number; mismatches: number }> {
    const [receivables, payables] = await Promise.all([
      this.prisma.receivable.findMany({
        where: { recordStatus: DebtRecordStatus.OPEN },
        select: { id: true },
        take: 100,
      }),
      this.prisma.payable.findMany({
        where: { outstandingAmountVnd: { gt: 0n } },
        select: { id: true },
        take: 100,
      }),
    ]);

    let checked = 0;
    let mismatches = 0;

    for (const r of receivables) {
      checked += 1;
      try {
        await this.prisma.$transaction(
          (tx) => this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AR, r.id),
          DEBT_TRANSACTION_OPTIONS,
        );
      } catch (error) {
        mismatches += 1;
        await this.recordMismatchAlert(DebtType.AR, r.id, error);
      }
    }

    for (const p of payables) {
      checked += 1;
      try {
        await this.prisma.$transaction(
          (tx) => this.ledger.verifyObligationLedgerConsistency(tx, DebtType.AP, p.id),
          DEBT_TRANSACTION_OPTIONS,
        );
      } catch (error) {
        mismatches += 1;
        await this.recordMismatchAlert(DebtType.AP, p.id, error);
      }
    }

    return { checked, mismatches };
  }

  private async recordMismatchAlert(
    debtType: DebtType,
    obligationId: string,
    error: unknown,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(`Phát hiện lệch sổ cái ${debtType}:${obligationId}: ${message}`);
    try {
      await this.prisma.$transaction(
        (tx) =>
          recordDebtAudit(tx, {
            actor: SYSTEM_DEBT_ACTOR,
            action: 'LEDGER_CONSISTENCY_ALERT',
            objectType: debtType,
            objectId: obligationId,
            reason: message,
          }),
        DEBT_TRANSACTION_OPTIONS,
      );
    } catch {
      // Tránh làm gián đoạn vòng quét định kỳ
    }
  }
}
