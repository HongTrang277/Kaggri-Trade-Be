import type { Prisma } from '../../../generated/prisma/client.js';
import { OrderActorType, UserRole } from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';

/** Các financial fact ghi trong cùng transaction; Module 9 đọc từ payment_audit_events. */
export const PaymentAuditAction = {
  PAYMENT_INITIATED: 'PAYMENT_INITIATED',
  PAYMENT_SUCCEEDED: 'PAYMENT_SUCCEEDED',
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  PAYMENT_EXPIRED: 'PAYMENT_EXPIRED',
  PAYMENT_EVENT_IGNORED: 'PAYMENT_EVENT_IGNORED',
  PAYMENT_REQUIRES_RECONCILIATION: 'PAYMENT_REQUIRES_RECONCILIATION',
  RECONCILIATION_RESOLVED: 'RECONCILIATION_RESOLVED',
  ORDER_CLOSED: 'ORDER_CLOSED',
  REFUND_REQUESTED: 'REFUND_REQUESTED',
  REFUND_SUCCEEDED: 'REFUND_SUCCEEDED',
  REFUND_FAILED: 'REFUND_FAILED',
} as const;

export interface PaymentActor {
  type: OrderActorType;
  userId: string | null;
  requestId?: string;
}

export const SYSTEM_ACTOR: PaymentActor = { type: OrderActorType.SYSTEM, userId: null };

export function actorFromUser(user: { id: string; role: UserRole }, requestId?: string): PaymentActor {
  const type =
    user.role === UserRole.ADMIN
      ? OrderActorType.ADMIN
      : user.role === UserRole.VENDOR
        ? OrderActorType.VENDOR
        : OrderActorType.BUYER;
  return { type, userId: user.id, ...(requestId ? { requestId } : {}) };
}

export interface PaymentAuditEntry {
  paymentId: string;
  action: keyof typeof PaymentAuditAction;
  actor: PaymentActor;
  attemptId?: string;
  refundId?: string;
  previousStatus?: string;
  nextStatus?: string;
  metadata?: Prisma.InputJsonValue;
}

export async function recordPaymentAudit(tx: PrismaTransactionClient, entry: PaymentAuditEntry): Promise<void> {
  const actor = entry.actor ?? SYSTEM_ACTOR;
  await tx.paymentAuditEvent.create({
    data: {
      paymentId: entry.paymentId,
      action: entry.action,
      actorType: actor.type,
      actorUserId: actor.userId,
      attemptId: entry.attemptId ?? null,
      refundId: entry.refundId ?? null,
      previousStatus: entry.previousStatus ?? null,
      nextStatus: entry.nextStatus ?? null,
      requestId: actor.requestId ?? null,
      ...(entry.metadata === undefined ? {} : { metadata: entry.metadata }),
    },
  });
}

export const PAYMENT_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 30_000 };
