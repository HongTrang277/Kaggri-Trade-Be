import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../common/decorators/current-user.decorator.js';
import { Roles } from '../../../common/decorators/roles.decorator.js';
import { ApiDataResponse } from '../../../common/swagger/api-response.decorators.js';
import { UserRole } from '../../../generated/prisma/enums.js';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import { CartApiErrors } from '../cart.decorator.js';
import { AddToCartDto, BulkDeleteCartItemsDto, BulkUpdateCartItemsDto, UpdateCartItemDto } from '../dto/cart.dto.js';
import { CartResponseDto } from '../dto/cart-response.dto.js';
import { CartService } from '../services/cart.service.js';

@ApiTags('Giỏ hàng người mua')
@ApiBearerAuth()
@Roles(UserRole.BUYER)
@Controller('cart')
@CartApiErrors()
export class CartController {
  constructor(private readonly service: CartService) {}

  @Get()
  @ApiOperation({ summary: 'Xem giỏ hàng hiện tại kèm kiểm tra tính khả dụng, giá và tồn kho' })
  @ApiDataResponse(CartResponseDto, 200, 'Giỏ hàng của người mua hiện tại')
  getCart(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getCart(user.id);
  }

  @Post('items')
  @ApiOperation({ summary: 'Thêm sản phẩm vào giỏ hàng (cộng dồn nếu đã có)' })
  @ApiDataResponse(CartResponseDto, 201, 'Đã thêm sản phẩm vào giỏ hàng thành công')
  addItem(@CurrentUser() user: AuthenticatedUser, @Body() dto: AddToCartDto) {
    return this.service.addToCart(user.id, dto);
  }

  @Patch('items')
  @ApiOperation({ summary: 'Cập nhật số lượng nhiều sản phẩm trong giỏ hàng cùng lúc' })
  @ApiDataResponse(CartResponseDto, 200, 'Đã cập nhật số lượng các dòng giỏ hàng')
  bulkUpdateItems(@CurrentUser() user: AuthenticatedUser, @Body() dto: BulkUpdateCartItemsDto) {
    return this.service.bulkUpdateCartItems(user.id, dto);
  }

  @Post('items/bulk-delete')
  @ApiOperation({ summary: 'Xóa nhiều dòng sản phẩm được chọn khỏi giỏ hàng' })
  @ApiDataResponse(CartResponseDto, 200, 'Đã xóa các dòng sản phẩm khỏi giỏ hàng')
  bulkDeleteItems(@CurrentUser() user: AuthenticatedUser, @Body() dto: BulkDeleteCartItemsDto) {
    return this.service.bulkDeleteCartItems(user.id, dto);
  }

  @Patch('items/:itemId')
  @ApiOperation({ summary: 'Cập nhật số lượng sản phẩm trong giỏ hàng' })
  @ApiDataResponse(CartResponseDto, 200, 'Đã cập nhật số lượng thành công')
  updateItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('itemId') itemId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.service.updateCartItem(user.id, itemId, dto);
  }

  @Delete('items/:itemId')
  @ApiOperation({ summary: 'Xóa một sản phẩm khỏi giỏ hàng' })
  @ApiDataResponse(CartResponseDto, 200, 'Đã xóa sản phẩm khỏi giỏ hàng')
  removeItem(@CurrentUser() user: AuthenticatedUser, @Param('itemId') itemId: string) {
    return this.service.removeCartItem(user.id, itemId);
  }

  @Delete()
  @ApiOperation({ summary: 'Xóa toàn bộ sản phẩm trong giỏ hàng' })
  @ApiDataResponse(CartResponseDto, 200, 'Đã xóa sạch giỏ hàng')
  clearCart(@CurrentUser() user: AuthenticatedUser) {
    return this.service.clearCart(user.id);
  }
}
