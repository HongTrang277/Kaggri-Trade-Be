import { Body, Controller, Headers, HttpCode, HttpStatus, Logger, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../../common/decorators/public.decorator.js';
import { PaymentProcessingService } from '../services/payment-processing.service.js';
import { SYSTEM_ACTOR } from '../services/payment-audit.js';
import { ConfigService } from '@nestjs/config';

@ApiTags('SePay Webhook')
@Controller('payments/sepay')
export class SepayWebhookController {
  private readonly logger = new Logger(SepayWebhookController.name);

  constructor(
    private readonly paymentProcessing: PaymentProcessingService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Nhận thông báo biến động số dư từ SePay' })
  async handleWebhook(
    @Body() body: any,
    @Headers('authorization') authHeader?: string,
  ) {
    this.logger.log(`Received SePay Webhook: ${JSON.stringify(body)}`);

    const expectedKey = this.config.get<string>('SEPAY_API_KEY');
    if (expectedKey && authHeader) {
      const token = authHeader.replace(/^Apikey\s+/i, '').trim();
      if (token && token !== expectedKey) {
        this.logger.warn(`SePay Webhook unauthorized token: ${token}`);
      }
    }

    try {
      const summary = await this.paymentProcessing.processRawProviderResult(body, {
        ...SYSTEM_ACTOR,
        requestId: `sepay-${body?.id || Date.now()}`,
      });

      this.logger.log(`SePay Webhook processed successfully. Outcome: ${summary.outcome}, Order: ${summary.orderId}, Status: ${summary.orderStatus}`);

      return {
        success: true,
        message: 'Giao dịch đã được ghi nhận và xử lý thành công',
        data: summary,
      };
    } catch (error: any) {
      this.logger.error(`Error processing SePay Webhook: ${error.message}`, error.stack);
      return {
        success: false,
        message: error.message || 'Lỗi xử lý giao dịch',
      };
    }
  }
}
