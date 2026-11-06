import { Injectable } from '@nestjs/common';
import type { OrderActorType } from '../../../generated/prisma/enums.js';
import type { PrismaTransactionClient } from '../../cart/contracts/checkout-quote.contract.js';

export type OrderClosedReason = 'PAYMENT_EXPIRED' | 'CANCELLED_BY_BUYER' | 'CANCELLED_BY_ADMIN';

export interface OrderClosedEvent {
  orderId: string;
  reason: OrderClosedReason;
  actorType: OrderActorType;
  actorUserId: string | null;
}

export type OrderClosedHandler = (tx: PrismaTransactionClient, event: OrderClosedEvent) => Promise<void>;

/**
 * Cho phép Module 6 phản ứng khi Module 5 đóng đơn, trong cùng transaction với việc đóng đơn,
 * mà Module 5 không phụ thuộc ngược vào Module 6.
 */
@Injectable()
export class OrderPaymentLifecycleHooks {
  private readonly handlers: OrderClosedHandler[] = [];

  onOrderClosed(handler: OrderClosedHandler): void {
    this.handlers.push(handler);
  }

  async notifyOrderClosed(tx: PrismaTransactionClient, event: OrderClosedEvent): Promise<void> {
    for (const handler of this.handlers) await handler(tx, event);
  }
}
