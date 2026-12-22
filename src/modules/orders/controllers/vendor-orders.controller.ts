import { ShipOrderDto } from '../dto/vendor-order-actions.dto.js';
import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { VendorOrderQueryDto } from '../dto/order-query.dto.js';
import { VendorOrderPaginationResponseDto, VendorOrderResponseDto } from '../dto/order-response.dto.js';
import { ConfirmPreorderDto, RejectPreorderDto } from '../dto/vendor-order-actions.dto.js';
import { OrdersApiErrors } from '../orders.decorator.js';
import { VendorOrdersService } from '../services/vendor-orders.service.js';

@ApiTags('Đơn hàng của Nhà cung cấp')
@ApiBearerAuth()
@Roles(UserRole.VENDOR)
@Controller('vendor/orders')
@OrdersApiErrors()
export class VendorOrdersController {
  constructor(private readonly vendorOrdersService: VendorOrdersService) {}

  @Get()
  @ApiOperation({ summary: 'Xem danh sách các đơn hàng con thuộc về nhà cung cấp' })
  @ApiDataResponse(VendorOrderPaginationResponseDto, 200, 'Danh sách đơn hàng của Vendor')
  listOrders(@CurrentUser() user: AuthenticatedUser, @Query() query: VendorOrderQueryDto) {
    return this.vendorOrdersService.listVendorOrders(user.id, query);
  }

  @Get(':vendorOrderId')
  @ApiOperation({
    summary: 'Xem chi tiết đơn hàng con (ẩn các thông tin cá nhân của người mua)',
  })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Chi tiết đơn hàng của Vendor')
  getOrderDetail(@CurrentUser() user: AuthenticatedUser, @Param('vendorOrderId') id: string) {
    return this.vendorOrdersService.getVendorOrderDetail(user.id, id);
  }

  @Post(':vendorOrderId/confirm')
  @ApiOperation({
    summary: 'Xác nhận nguồn cung cho đơn hàng đặt trước (PREORDER)',
    description: 'Chỉ khi tất cả các Vendor cùng xác nhận thì đơn hàng mới được mở cho Buyer thanh toán.',
  })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã xác nhận nguồn cung thành công')
  confirmPreorder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vendorOrderId') id: string,
    @Body() dto: ConfirmPreorderDto,
  ) {
    return this.vendorOrdersService.confirmPreorder(user.id, id, dto);
  }

  @Post(':vendorOrderId/reject')
  @ApiOperation({
    summary: 'Từ chối đơn hàng đặt trước (PREORDER)',
    description: 'Áp dụng chính sách all-or-nothing: nếu một Vendor từ chối, toàn bộ đơn hàng đặt trước sẽ bị hủy.',
  })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã từ chối đơn hàng')
  rejectPreorder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('vendorOrderId') id: string,
    @Body() dto: RejectPreorderDto,
  ) {
    return this.vendorOrdersService.rejectPreorder(user.id, id, dto);
  }

  @Post(':vendorOrderId/prepare')
  @ApiOperation({ summary: 'Bắt đầu chuẩn bị hàng (chỉ gọi được khi đơn hàng đã thanh toán PAID)' })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã chuyển trạng thái sang đang chuẩn bị hàng')
  prepareOrder(@CurrentUser() user: AuthenticatedUser, @Param('vendorOrderId') id: string) {
    return this.vendorOrdersService.prepareOrder(user.id, id);
  }

  @Post(':vendorOrderId/allocate-stock')
  @ApiOperation({
    summary: 'Phân bổ tồn kho thực tế cho đơn PREORDER sau khi hàng đã về kho',
  })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã phân bổ tồn kho thực tế thành công')
  allocateStock(@CurrentUser() user: AuthenticatedUser, @Param('vendorOrderId') id: string) {
    return this.vendorOrdersService.allocateStock(user.id, id);
  }

  @Post(':vendorOrderId/ready-to-ship')
  @ApiOperation({
    summary: 'Đánh dấu đơn hàng đã đóng gói xong, sẵn sàng để lấy hàng',
    description: 'Bắt buộc toàn bộ sản phẩm trong đơn đã được phân bổ đủ tồn kho thực tế.',
  })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã chuyển trạng thái sang READY_TO_SHIP')
  readyToShip(@CurrentUser() user: AuthenticatedUser, @Param('vendorOrderId') id: string) {
    return this.vendorOrdersService.readyToShip(user.id, id);
  }

  @Post(':vendorOrderId/ship')
  @ApiOperation({ summary: 'Đánh dấu đơn hàng đang giao vận chuyển (SHIPPED)' })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã chuyển trạng thái sang SHIPPED')
  shipOrder(@CurrentUser() user: AuthenticatedUser, @Param('vendorOrderId') id: string, @Body() dto: ShipOrderDto) {
    return this.vendorOrdersService.shipOrder(user.id, id, dto?.trackingCode);
  }

  @Post(':vendorOrderId/deliver')
  @ApiOperation({ summary: 'Đánh dấu đơn hàng đã giao tới điểm nhận của Người mua (DELIVERED)' })
  @ApiDataResponse(VendorOrderResponseDto, 200, 'Đã chuyển trạng thái sang DELIVERED')
  markDelivered(@CurrentUser() user: AuthenticatedUser, @Param('vendorOrderId') id: string) {
    return this.vendorOrdersService.markDelivered(user.id, id);
  }
}
