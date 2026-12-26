import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CheckoutQuoteResponseDto } from '../cart/dto/checkout-response.dto.js';
import { OrdersApiErrors } from '../orders/orders.decorator.js';
import {
  CreateRecurringOrderDto,
  RecurringOrderListResponseDto,
  RecurringOrderResponseDto,
  RejectRecurringOrderDto,
} from './dto/recurring-order.dto.js';
import { RecurringOrdersService } from './recurring-orders.service.js';

@ApiTags('Đơn định kỳ của Người mua')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('recurring-orders')
@OrdersApiErrors()
export class BuyerRecurringOrdersController {
  constructor(private readonly service: RecurringOrdersService) {}

  @Post()
  @ApiOperation({ summary: 'Tạo lịch mua định kỳ và gửi Nhà cung cấp xác nhận' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Lịch đã được gửi tới Nhà cung cấp')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateRecurringOrderDto) {
    return this.service.create(user.id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Danh sách lịch định kỳ của Buyer kèm 10 kỳ gần nhất' })
  @ApiDataResponse(RecurringOrderListResponseDto, 200, 'Danh sách lịch định kỳ')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listForBuyer(user.id);
  }

  @Post(':id/pause')
  @ApiOperation({ summary: 'Tạm dừng lịch định kỳ đang chạy' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Lịch đã tạm dừng')
  pause(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.pause(user.id, id);
  }

  @Post(':id/resume')
  @ApiOperation({ summary: 'Tiếp tục lịch đã tạm dừng từ ngày giao kế tiếp' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Lịch đã chạy lại')
  resume(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.resume(user.id, id);
  }

  @Post(':id/cancel')
  @ApiOperation({ summary: 'Hủy lịch định kỳ và bỏ qua các kỳ chưa đặt' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Lịch đã hủy')
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.cancel(user.id, id);
  }

  @Post('occurrences/:occurrenceId/quote')
  @ApiOperation({
    summary: 'Tạo báo giá cho một kỳ giao theo giá và tồn kho hiện tại',
    description: 'Dùng báo giá trả về với POST /orders như đơn thông thường. Mỗi kỳ chỉ tạo được một đơn hàng.',
  })
  @ApiDataResponse(CheckoutQuoteResponseDto, 201, 'Báo giá của kỳ giao')
  quote(@CurrentUser() user: AuthenticatedUser, @Param('occurrenceId', ParseUUIDPipe) id: string) {
    return this.service.quoteOccurrence(user.id, id);
  }

  @Post('occurrences/:occurrenceId/skip')
  @ApiOperation({ summary: 'Bỏ qua một kỳ giao đang chờ xác nhận' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Đã bỏ qua kỳ giao')
  skip(@CurrentUser() user: AuthenticatedUser, @Param('occurrenceId', ParseUUIDPipe) id: string) {
    return this.service.skipOccurrence(user.id, id);
  }
}

@ApiTags('Đơn định kỳ của Nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor/recurring-orders')
@OrdersApiErrors()
export class VendorRecurringOrdersController {
  constructor(private readonly service: RecurringOrdersService) {}

  @Get()
  @ApiOperation({ summary: 'Danh sách lịch định kỳ gửi tới Nhà cung cấp (ẩn thông tin cá nhân Buyer)' })
  @ApiDataResponse(RecurringOrderListResponseDto, 200, 'Danh sách lịch định kỳ')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.listForVendor(user.id);
  }

  @Post(':id/accept')
  @ApiOperation({ summary: 'Chấp nhận cung ứng theo lịch định kỳ' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Lịch đã được kích hoạt')
  accept(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.accept(user.id, id);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Từ chối lịch định kỳ kèm lý do' })
  @ApiDataResponse(RecurringOrderResponseDto, 201, 'Lịch đã bị từ chối')
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectRecurringOrderDto,
  ) {
    return this.service.reject(user.id, id, dto.reason);
  }
}
