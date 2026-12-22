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

export interface DeliveryAcceptedEvent {
  parentOrderId: string;
  vendorOrderId: string;
  acceptanceRef: string;
  acceptedAt: Date;
  acceptedGoodsAmountVnd: number;
  actorType: OrderActorType;
  actorUserId: string | null;
}

export interface DebtPayosSettledEvent {
  debtPaymentId: string;
  outcome: 'SUCCEEDED' | 'FAILED';
  providerReference: string;
  amountVnd: number;
  reason?: string;
}

export type OrderClosedHandler = (tx: PrismaTransactionClient, event: OrderClosedEvent) => Promise<void>;
export type DeliveryAcceptedHandler = (tx: PrismaTransactionClient, event: DeliveryAcceptedEvent) => Promise<void>;
export type OrderPaymentCapturedHandler = (tx: PrismaTransactionClient, paymentId: string, receivedAt: Date) => Promise<void>;
export type DebtPayosSettledHandler = (event: DebtPayosSettledEvent) => Promise<void>;

/**
 * Cho phép Module 6 & Module Công nợ phản ứng đồng bộ trong transaction hoặc callback của Module 5/6
 * mà không tạo phụ thuộc vòng tròn.
 */
@Injectable()
export class OrderPaymentLifecycleHooks {
  private readonly handlers: OrderClosedHandler[] = [];
  private readonly deliveryAcceptedHandlers: DeliveryAcceptedHandler[] = [];
  private readonly orderPaymentCapturedHandlers: OrderPaymentCapturedHandler[] = [];
  private readonly debtPayosHandlers: DebtPayosSettledHandler[] = [];

  onOrderClosed(handler: OrderClosedHandler): void {
    this.handlers.push(handler);
  }

  onDeliveryAccepted(handler: DeliveryAcceptedHandler): void {
    this.deliveryAcceptedHandlers.push(handler);
  }

  onDebtPayosSettled(handler: DebtPayosSettledHandler): void {
    this.debtPayosHandlers.push(handler);
  }

  onOrderPaymentCaptured(handler: OrderPaymentCapturedHandler): void {
    this.orderPaymentCapturedHandlers.push(handler);
  }

  async notifyOrderPaymentCaptured(tx: PrismaTransactionClient, paymentId: string, receivedAt: Date): Promise<void> {
    for (const handler of this.orderPaymentCapturedHandlers) await handler(tx, paymentId, receivedAt);
  }

  async notifyOrderClosed(tx: PrismaTransactionClient, event: OrderClosedEvent): Promise<void> {
    for (const handler of this.handlers) await handler(tx, event);
  }

  async notifyDeliveryAccepted(tx: PrismaTransactionClient, event: DeliveryAcceptedEvent): Promise<void> {
    for (const handler of this.deliveryAcceptedHandlers) await handler(tx, event);
  }

  async notifyDebtPayosSettled(event: DebtPayosSettledEvent): Promise<void> {
    for (const handler of this.debtPayosHandlers) await handler(event);
  }
}
