import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderExpiryService } from './order-expiry.service.js';

/**
 * Chạy định kỳ các tác vụ hết hạn của OrderExpiryService. Không chứa logic nghiệp vụ riêng.
 * An toàn khi chạy nhiều instance vì mỗi đơn được xử lý dưới khóa hàng.
 */
@Injectable()
export class OrderExpiryScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OrderExpiryScheduler.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly expiry: OrderExpiryService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    const intervalSeconds = Number(this.config.get<string>('ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS') ?? 60);
    if (intervalSeconds <= 0) return;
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
      await this.expiry.processExpiredPaymentOrders();
      await this.expiry.processExpiredPreorders();
      await this.expiry.processConfirmationWarnings();
      await this.expiry.processPaymentWarnings();
    } catch (error) {
      this.logger.error(`Lỗi quét đơn hết hạn: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
