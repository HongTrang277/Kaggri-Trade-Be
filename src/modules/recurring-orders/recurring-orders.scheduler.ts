import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RecurringOrdersService } from './recurring-orders.service.js';

/** Quét lịch định kỳ theo chu kỳ. An toàn khi chạy nhiều instance vì mỗi lịch được xử lý dưới khóa hàng. */
@Injectable()
export class RecurringOrdersScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(RecurringOrdersScheduler.name);
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly recurringOrders: RecurringOrdersService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    const intervalSeconds = Number(this.config.get<string>('RECURRING_ORDER_SWEEP_INTERVAL_SECONDS') ?? 60);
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
      await this.recurringOrders.processDue();
    } catch (error) {
      this.logger.error(`Lỗi quét lịch định kỳ: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
