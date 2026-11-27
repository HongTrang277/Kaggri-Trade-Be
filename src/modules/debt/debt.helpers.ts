import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { Prisma } from '../../generated/prisma/client.js';
import {
  DebtBucket,
  DebtRecordStatus,
  OrderActorType,
} from '../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../cart/contracts/checkout-quote.contract.js';
import type { DebtActor } from './debt.decorator.js';

export const DEBT_TRANSACTION_OPTIONS = {
  maxWait: 10_000,
  timeout: 30_000,
};

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type AgingBucketKey =
  | 'NOT_DUE'
  | 'DUE_TODAY'
  | 'OVERDUE_1_7'
  | 'OVERDUE_8_15'
  | 'OVERDUE_16_30'
  | 'OVERDUE_31_PLUS';

export const AGING_BUCKET_LABELS: Record<AgingBucketKey, string> = {
  NOT_DUE: 'Chưa đến hạn',
  DUE_TODAY: 'Đến hạn hôm nay',
  OVERDUE_1_7: 'Quá hạn 1-7 ngày',
  OVERDUE_8_15: 'Quá hạn 8-15 ngày',
  OVERDUE_16_30: 'Quá hạn 16-30 ngày',
  OVERDUE_31_PLUS: 'Quá hạn trên 30 ngày',
};

export const AGING_BUCKET_KEYS: AgingBucketKey[] = [
  'NOT_DUE',
  'DUE_TODAY',
  'OVERDUE_1_7',
  'OVERDUE_8_15',
  'OVERDUE_16_30',
  'OVERDUE_31_PLUS',
];

export function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxBigInt(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

export function absBigInt(a: bigint): bigint {
  return a < 0n ? -a : a;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return JSON.stringify(value.toString());
    return JSON.stringify(value);
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Hex(value: unknown): string {
  const input = typeof value === 'string' ? value : canonicalJson(value);
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Tính số ngày quá hạn theo lịch Việt Nam (UTC+7).
 * Trả về < 0 nếu chưa đến hạn, 0 nếu đến hạn hôm nay, > 0 nếu quá hạn.
 */
export function vietnamOverdueDays(dueAt: Date, asOf: Date = new Date()): number {
  const dueDay = Math.floor((dueAt.getTime() + VIETNAM_OFFSET_MS) / DAY_MS);
  const asOfDay = Math.floor((asOf.getTime() + VIETNAM_OFFSET_MS) / DAY_MS);
  return asOfDay - dueDay;
}

export function classifyAgingBucket(dueAt: Date, asOf: Date = new Date()): AgingBucketKey {
  if (dueAt.getTime() > asOf.getTime()) {
    const days = vietnamOverdueDays(dueAt, asOf);
    return days === 0 ? 'DUE_TODAY' : 'NOT_DUE';
  }
  const days = vietnamOverdueDays(dueAt, asOf);
  if (days <= 0) return 'DUE_TODAY';
  if (days <= 7) return 'OVERDUE_1_7';
  if (days <= 15) return 'OVERDUE_8_15';
  if (days <= 30) return 'OVERDUE_16_30';
  return 'OVERDUE_31_PLUS';
}

export function computeDueStatus(
  outstandingAmountVnd: bigint,
  recordStatus: DebtRecordStatus,
  dueAt: Date,
  asOf: Date = new Date(),
): 'SETTLED' | 'NOT_DUE' | 'DUE_TODAY' | 'OVERDUE' {
  if (recordStatus !== DebtRecordStatus.OPEN || outstandingAmountVnd <= 0n) {
    return 'SETTLED';
  }
  if (dueAt.getTime() < asOf.getTime()) {
    const days = vietnamOverdueDays(dueAt, asOf);
    return days > 0 ? 'OVERDUE' : 'DUE_TODAY';
  }
  const days = vietnamOverdueDays(dueAt, asOf);
  return days === 0 ? 'DUE_TODAY' : 'NOT_DUE';
}

export function computeReceivablePaymentStatus(
  originalAmountVnd: bigint,
  outstandingAmountVnd: bigint,
  recordStatus: DebtRecordStatus,
): 'VOIDED' | 'PAID' | 'PARTIALLY_PAID' | 'UNPAID' {
  if (recordStatus === DebtRecordStatus.VOIDED) return 'VOIDED';
  if (outstandingAmountVnd <= 0n || recordStatus === DebtRecordStatus.CLOSED) return 'PAID';
  if (outstandingAmountVnd < originalAmountVnd) return 'PARTIALLY_PAID';
  return 'UNPAID';
}

export function computePayableStatus(payable: {
  originalAmountVnd: bigint;
  outstandingAmountVnd: bigint;
  finalizedUnpaidAmountVnd: bigint;
  heldAmountVnd: bigint;
}): 'PAID' | 'PARTIALLY_PAID' | 'HELD' | 'FINALIZED_UNPAID' | 'OPEN' {
  if (payable.outstandingAmountVnd <= 0n) return 'PAID';
  if (payable.outstandingAmountVnd < payable.originalAmountVnd) return 'PARTIALLY_PAID';
  if (payable.finalizedUnpaidAmountVnd > 0n) return 'FINALIZED_UNPAID';
  if (payable.heldAmountVnd > 0n) return 'HELD';
  return 'OPEN';
}

export function normalizePagination(query: { page?: number; limit?: number; pageSize?: number }) {
  const page = Math.max(1, query.page ?? 1);
  const limit = Math.min(100, Math.max(1, query.pageSize ?? query.limit ?? 20));
  return { page, limit, skip: (page - 1) * limit };
}

export function parseDateRange(
  from?: string,
  to?: string,
): { fromDate?: Date | undefined; toDate?: Date | undefined } {
  let fromDate: Date | undefined;
  let toDate: Date | undefined;
  if (from) {
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(from) ? `${from}T00:00:00.000Z` : from;
    fromDate = new Date(normalized);
    if (Number.isNaN(fromDate.getTime())) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Tham số from không hợp lệ', HttpStatus.BAD_REQUEST);
    }
  }
  if (to) {
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to;
    toDate = new Date(normalized);
    if (Number.isNaN(toDate.getTime())) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Tham số to không hợp lệ', HttpStatus.BAD_REQUEST);
    }
  }
  if (fromDate && toDate && fromDate > toDate) {
    throw new AppException(ErrorCode.VALIDATION_ERROR, 'Khoảng thời gian from phải nhỏ hơn hoặc bằng to', HttpStatus.BAD_REQUEST);
  }
  return { fromDate, toDate };
}

/**
 * Chống CSV formula injection khi xuất file cho kế toán.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function buildCsv(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export function maskBankAccountNumber(accountNumber: string): {
  maskedAccountNumber: string;
  accountLast4: string;
} {
  const cleaned = accountNumber.replace(/\s+/g, '');
  const accountLast4 = cleaned.slice(-4);
  const maskedPrefix = '*'.repeat(Math.max(4, cleaned.length - 4));
  return {
    maskedAccountNumber: `${maskedPrefix}${accountLast4}`,
    accountLast4,
  };
}

export async function recordDebtAudit(
  tx: PrismaTransactionClient,
  input: {
    actor?: DebtActor;
    action: string;
    objectType: string;
    objectId: string;
    reason?: string | null;
    beforeData?: Prisma.InputJsonValue;
    afterData?: Prisma.InputJsonValue;
  },
): Promise<void> {
  const actor = input.actor ?? { type: OrderActorType.SYSTEM, userId: null };
  await tx.debtAuditEvent.create({
    data: {
      actorUserId: actor.userId,
      actorType: actor.type,
      action: input.action,
      objectType: input.objectType,
      objectId: input.objectId,
      reason: input.reason ?? null,
      ...(input.beforeData !== undefined ? { beforeData: input.beforeData } : {}),
      ...(input.afterData !== undefined ? { afterData: input.afterData } : {}),
      requestId: actor.requestId ?? null,
    },
  });
}

export async function enqueueDebtOutbox(
  tx: PrismaTransactionClient,
  eventType: string,
  aggregateId: string,
  payload: Prisma.InputJsonValue,
): Promise<void> {
  await tx.debtOutboxEvent.create({
    data: {
      eventType,
      aggregateId,
      payload,
    },
  });
}

export function assertNonZeroBucketChange(bucket: DebtBucket, amount: bigint): void {
  if (amount <= 0n) {
    throw new AppException(
      ErrorCode.INVALID_AMOUNT,
      `Số tiền chuyển bucket ${bucket} phải lớn hơn 0`,
      HttpStatus.BAD_REQUEST,
    );
  }
}
