import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { OrderQueryDto } from '../dto/order-query.dto.js';
import {
  OrderPaginationResponseDto,
  OrderStatusHistoryResponseDto,
  ParentOrderResponseDto,
} from '../dto/order-response.dto.js';
import { CancelOrderDto } from '../dto/vendor-order-actions.dto.js';
import { OrdersApiErrors } from '../orders.decorator.js';
import { OrdersService } from '../services/orders.service.js';

@ApiTags('Quản trị đơn hàng')
@ApiBearerAuth()
@Roles(UserRole.ADMIN)
@Controller('admin/orders')
@OrdersApiErrors()
export class AdminOrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Get()
  @ApiOperation({ summary: 'Xem toàn bộ đơn hàng trong hệ thống (kèm bộ lọc và phân trang)' })
  @ApiDataResponse(OrderPaginationResponseDto, 200, 'Danh sách đơn hàng toàn hệ thống')
  listOrders(@Query() query: OrderQueryDto) {
    return this.ordersService.listAdminOrders(query);
  }

  @Get(':orderId')
  @ApiOperation({ summary: 'Xem chi tiết toàn diện đơn cha và các đơn con của Vendor' })
  @ApiDataResponse(ParentOrderResponseDto, 200, 'Chi tiết đơn hàng')
  getOrderDetail(@Param('orderId') orderId: string) {
    return this.ordersService.getAdminOrderDetail(orderId);
  }

  @Get(':orderId/history')
  @ApiOperation({ summary: 'Xem lịch sử quyết định và thay đổi trạng thái của đơn hàng' })
  @ApiDataResponse(OrderStatusHistoryResponseDto, 200, 'Nhật ký audit trạng thái')
  getOrderHistory(@Param('orderId') orderId: string) {
    return this.ordersService.getAdminOrderHistory(orderId);
  }

  @Post(':orderId/cancel')
  @ApiOperation({
    summary: 'Quản trị viên hủy đơn hàng khẩn cấp (kèm lý do và ghi nhận nghĩa vụ hoàn tiền)',
  })
  @ApiDataResponse(ParentOrderResponseDto, 200, 'Đã hủy đơn hàng thành công')
  cancelOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orderId') orderId: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.ordersService.cancelOrderByAdmin(user.id, orderId, dto.reason || 'Quản trị viên hủy đơn');
  }
}
