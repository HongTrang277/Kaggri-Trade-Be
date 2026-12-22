import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { PayosService } from './payos.service.js';

function setup() {
  const lookup = vi.fn().mockResolvedValue({ id: 'attempt', amountVnd: 2_000n, payment: { buyerId: 'buyer' } });
  const get = vi.fn().mockResolvedValue({ orderCode: 123, status: 'CANCELLED', amount: 2_000, amountPaid: 0 });
  const cancelOrderByBuyer = vi.fn().mockResolvedValue({ status: 'CANCELLED' });
  const service = new PayosService(
    new ConfigService({ FRONTEND_URL: 'https://trade.example.com' }),
    { paymentAttempt: { findFirst: lookup } } as never, {} as never, { cancelOrderByBuyer } as never,
  );
  Object.defineProperty(service, 'payos', { value: { paymentRequests: { get } } });
  return { service, lookup, get, cancelOrderByBuyer };
}

describe('Verified PayOS cancellation', () => {
  it('checks the local pending PayOS attempt and the verified state before cancelling', async () => {
    const { service, lookup, get, cancelOrderByBuyer } = setup();
    const result = await service.handleCancel('order', 123);
    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        provider: 'PAYOS', providerReference: '123', status: 'PENDING',
        payment: { parentOrderId: 'order', status: 'PENDING', successfulAttemptId: null },
      },
    }));
    expect(get).toHaveBeenCalledWith(123);
    expect(cancelOrderByBuyer).toHaveBeenCalledWith('buyer', 'order', expect.anything(), {
      attemptId: 'attempt', reference: '123', amountVnd: 2_000n,
    });
    expect(result).toMatchObject({ success: true, redirectUrl: 'https://trade.example.com/buyer/orders?cancelled=true&orderId=order' });
  });

  it('requires a pending attempt tied to the target order', async () => {
    const { service, lookup, get, cancelOrderByBuyer } = setup();
    lookup.mockResolvedValue(null);
    expect((await service.handleCancel('order', 123)).success).toBe(false);
    expect(get).not.toHaveBeenCalled();
    expect(cancelOrderByBuyer).not.toHaveBeenCalled();
  });

  it.each([{ status: 'PAID' }, { amountPaid: 1 }, { orderCode: 124 }, { amount: 2_001 }])(
    'rejects an unverified gateway response %j', async (override) => {
      const { service, get, cancelOrderByBuyer } = setup();
      get.mockResolvedValue({ orderCode: 123, status: 'CANCELLED', amount: 2_000, amountPaid: 0, ...override });
      expect((await service.handleCancel('order', 123)).success).toBe(false);
      expect(cancelOrderByBuyer).not.toHaveBeenCalled();
    },
  );
});
