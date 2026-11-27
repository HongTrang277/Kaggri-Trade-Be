import { Body, Controller, Get, Headers, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CreateOrderDto } from '../dto/create-order.dto.js';
import { OrderQueryDto } from '../dto/order-query.dto.js';
import {
  OrderPaginationResponseDto,
  OrderStatusHistoryResponseDto,
  ParentOrderResponseDto,
} from '../dto/order-response.dto.js';
import { AcceptDeliveryDto, CancelOrderDto } from '../dto/vendor-order-actions.dto.js';
import { VendorOrderResponseDto } from '../dto/order-response.dto.js';
import { OrdersApiErrors } from '../orders.decorator.js';
import { OrdersService } from '../services/orders.service.js';
import { VendorOrdersService } from '../services/vendor-orders.service.js';

@ApiTags('Đơn hàng của Người mua')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('orders')
@OrdersApiErrors()
export class BuyerOrdersController {
  constructor(
    private readonly ordersService: OrdersService,
    private readonly vendorOrdersService: VendorOrdersService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Tạo đơn hàng từ CheckoutQuote',
    description:
      'Yêu cầu truyền Idempotency-Key. Tự động kiểm tra lại giá, tồn kho, tạo ParentOrder và các VendorOrder tương ứng, giữ tồn kho cho đơn IN_STOCK và xóa giỏ hàng.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Khóa chống tạo đơn trùng lặp (duy nhất cho mỗi lần đặt đơn)',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @ApiDataResponse(ParentOrderResponseDto, 201, 'Đơn hàng đã được tạo thành công')
  createOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateOrderDto,
  ) {
    return this.ordersService.createOrder(user.id, idempotencyKey, dto);
  }

  @Get()
  @ApiOperation({ summary: 'Xem danh sách đơn hàng đã đặt của người mua' })
  @ApiDataResponse(OrderPaginationResponseDto, 200, 'Danh sách đơn hàng của người mua')
  listOrders(@CurrentUser() user: AuthenticatedUser, @Query() query: OrderQueryDto) {
    return this.ordersService.listBuyerOrders(user.id, query);
  }

  @Get(':orderId')
  @ApiOperation({ summary: 'Xem chi tiết đơn hàng (bao gồm đơn cha và các đơn con theo Vendor)' })
  @ApiDataResponse(ParentOrderResponseDto, 200, 'Thông tin chi tiết đơn hàng')
  getOrderDetail(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string) {
    return this.ordersService.getBuyerOrderDetail(user.id, orderId);
  }

  @Post(':orderId/cancel')
  @ApiOperation({ summary: 'Hủy đơn hàng chưa thanh toán (hoặc đang chờ xác nhận đặt trước)' })
  @ApiDataResponse(ParentOrderResponseDto, 200, 'Đơn hàng đã được hủy và giải phóng tồn kho đã giữ')
  cancelOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId') orderId: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.cancelOrderByBuyer(user.id, orderId, dto);
  }

  @Get(':orderId/history')
  @ApiOperation({ summary: 'Xem lịch sử các bước thay đổi trạng thái của đơn hàng' })
  @ApiDataResponse(OrderStatusHistoryResponseDto, 200, 'Lịch sử trạng thái đơn hàng')
  getOrderHistory(@CurrentUser() user: AuthenticatedUser, @Param('orderId') orderId: string) {
    return this.ordersService.getBuyerOrderHistory(user.id, orderId);
  }

  @Post('vendor-orders/:vendorOrderId/accept')
  @ApiOperation({
    summary: 'Người mua xác nhận nghiệm thu hàng cho đơn hàng con (ghi nhận AR/AP công nợ)',
  })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã nghiệm thu đơn hàng con thành công')
  acceptDelivery(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vendorOrderId') vendorOrderId: string,
    @Body() dto: AcceptDeliveryDto,
  ) {
    return this.vendorOrdersService.acceptDelivery(user.id, vendorOrderId, dto);
  }
}
