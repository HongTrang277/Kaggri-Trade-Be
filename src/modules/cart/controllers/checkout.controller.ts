import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiResponse, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CartApiErrors } from '../cart.decorator.js';
import { CheckoutPreviewDto, ListQuotesQueryDto } from '../dto/checkout.dto.js';
import {
  CheckoutPreviewResponseDto,
  CheckoutQuotePaginationResponseDto,
  CheckoutQuoteResponseDto,
  DeliveryAreaResponseDto,
} from '../dto/checkout-response.dto.js';
import { CheckoutService } from '../services/checkout.service.js';
import { DELIVERY_AREAS } from '../services/ghn-areas.js';

@ApiTags('Thanh toán & Báo giá')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('checkout')
@CartApiErrors()
export class CheckoutController {
  constructor(private readonly service: CheckoutService) {}

  @Post('preview')
  @ApiOperation({
    summary: 'Tạo báo giá thanh toán (Checkout Preview) cho các sản phẩm đã chọn trong giỏ hàng',
    description:
      'Tự động phân nhóm theo nhà cung cấp và tách thành 2 báo giá độc lập nếu đơn hàng vừa có sản phẩm IN_STOCK vừa có sản phẩm PREORDER.',
  })
  @ApiDataResponse(CheckoutPreviewResponseDto, 201, 'Báo giá đã được tạo thành công')
  preview(@CurrentUser() user: AuthenticatedUser, @Body() dto: CheckoutPreviewDto) {
    return this.service.preview(user.id, dto);
  }

  @Get('delivery-areas')
  @ApiOperation({ summary: 'Danh sách tỉnh/thành và phường/xã hiện hành để chọn địa chỉ giao hàng' })
  @ApiExtraModels(DeliveryAreaResponseDto)
  @ApiResponse({ status: 200, description: 'Danh sách tỉnh/thành kèm phường/xã', schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: getSchemaPath(DeliveryAreaResponseDto) } } } } })
  listDeliveryAreas(): DeliveryAreaResponseDto[] {
    return DELIVERY_AREAS;
  }

  @Get('quotes')
  @ApiOperation({
    summary: 'Danh sách báo giá thanh toán của Buyer với phân trang và bộ lọc trạng thái',
    description: 'Hỗ trợ lọc theo trạng thái ACTIVE (chưa dùng & còn hạn), EXPIRED (hết hạn), CONSUMED (đã dùng tạo đơn).',
  })
  @ApiDataResponse(CheckoutQuotePaginationResponseDto, 200, 'Danh sách báo giá thanh toán của Buyer')
  listQuotes(@CurrentUser() user: AuthenticatedUser, @Query() query: ListQuotesQueryDto) {
    return this.service.listQuotes(user.id, query);
  }

  @Get('quotes/:quoteId')
  @ApiOperation({ summary: 'Xem chi tiết báo giá thanh toán theo ID kèm trạng thái hết hạn / đã sử dụng' })
  @ApiDataResponse(CheckoutQuoteResponseDto, 200, 'Thông tin chi tiết báo giá')
  getQuote(@CurrentUser() user: AuthenticatedUser, @Param('quoteId') quoteId: string) {
    return this.service.getQuote(user.id, quoteId);
  }
}
