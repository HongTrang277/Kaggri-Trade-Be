import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Public } from '../../../common/decorators/public.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { PayosService } from '../services/payos.service.js';

@ApiTags('PayOS VietQR')
@Controller('payments/payos')
export class PayosController {
  constructor(private readonly payosService: PayosService) {}

  @ApiBearerAuth()
  @Roles(UserRole.BUYER)
  @Post('orders/:orderId/checkout')
  @ApiOperation({ summary: 'Tạo link thanh toán PayOS VietQR' })
  async createCheckout(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.payosService.createPaymentLink(orderId, user.id, idempotencyKey);
  }

  @Public()
  @Get('return')
  @ApiOperation({ summary: 'Điểm chuyển hướng từ PayOS sau khi khách thanh toán' })
  async handleReturn(
    @Query('orderId') orderId: string,
    @Query('orderCode') orderCodeStr: string,
    @Res() res: Response,
  ) {
    const orderCode = Number(orderCodeStr) || 0;
    const result = await this.payosService.handleReturn(orderId, orderCode);
    return res.redirect(result.redirectUrl);
  }

  @Public()
  @Get('cancel')
  @ApiOperation({ summary: 'Điểm chuyển hướng từ PayOS khi khách bấm Hủy thanh toán' })
  async handleCancel(
    @Query('orderId', ParseUUIDPipe) orderId: string,
    @Query('orderCode') orderCodeStr: string,
    @Res() res: Response,
  ) {
    const orderCode = Number(orderCodeStr) || 0;
    const result = await this.payosService.handleCancel(orderId, orderCode);
    return res.redirect(result.redirectUrl);
  }

  @Public()
  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Webhook nhận thông báo thanh toán từ PayOS' })
  async handleWebhook(@Body() body: any) {
    return this.payosService.handleWebhook(body);
  }

  @ApiBearerAuth()
  @Roles(UserRole.BUYER)
  @Post('debt-payments/:debtPaymentId/checkout')
  @ApiOperation({ summary: 'Tạo link thanh toán PayOS VietQR cho giao dịch thu nợ' })
  async createDebtCheckout(
    @CurrentUser() user: AuthenticatedUser,
    @Param('debtPaymentId', ParseUUIDPipe) debtPaymentId: string,
  ) {
    return this.payosService.createDebtPaymentLink(debtPaymentId, user.id);
  }

  @Public()
  @Get('debt-return')
  @ApiOperation({ summary: 'Điểm chuyển hướng từ PayOS sau khi thanh toán công nợ' })
  async handleDebtReturn(
    @Query('debtPaymentId') debtPaymentId: string,
    @Query('orderCode') orderCodeStr: string,
    @Res() res: Response,
  ) {
    const orderCode = Number(orderCodeStr) || 0;
    const result = await this.payosService.handleDebtReturn(debtPaymentId, orderCode);
    return res.redirect(result.redirectUrl);
  }

  @Public()
  @Get('debt-cancel')
  @ApiOperation({ summary: 'Điểm chuyển hướng từ PayOS khi hủy thanh toán công nợ' })
  async handleDebtCancel(
    @Query('debtPaymentId') debtPaymentId: string,
    @Query('orderCode') orderCodeStr: string,
    @Res() res: Response,
  ) {
    const orderCode = Number(orderCodeStr) || 0;
    const result = await this.payosService.handleDebtCancel(debtPaymentId, orderCode);
    return res.redirect(result.redirectUrl);
  }
}
