import { ApiProperty } from '@nestjs/swagger';
import { CheckoutType, SaleUnit } from '../../../generated/prisma/enums.js';
import { DeliveryAddressDto } from './checkout.dto.js';

export class DeliveryAreaResponseDto {
  @ApiProperty({ description: 'Tên tỉnh/thành phố' })
  province!: string;

  @ApiProperty({ type: [String], description: 'Tên các phường/xã/đặc khu thuộc tỉnh' })
  wards!: string[];
}

export class QuoteItemResponseDto {
  @ApiProperty({ description: 'ID định danh của dòng báo giá' })
  id!: string;

  @ApiProperty({ description: 'ID sản phẩm' })
  productId!: string;

  @ApiProperty({ description: 'ID nhà cung cấp sở hữu sản phẩm' })
  vendorId!: string;

  @ApiProperty({ description: 'ID revision đã duyệt tại thời điểm tạo báo giá' })
  publishedRevisionId!: string;

  @ApiProperty({ description: 'Tên sản phẩm snapshot' })
  productNameSnapshot!: string;

  @ApiProperty({ enum: SaleUnit, description: 'Đơn vị bán snapshot' })
  saleUnitSnapshot!: SaleUnit;

  @ApiProperty({ description: 'Đơn giá VND snapshot' })
  unitPriceVnd!: number;

  @ApiProperty({ description: 'Số lượng đặt mua' })
  quantity!: number;

  @ApiProperty({ description: 'MOQ snapshot tại thời điểm báo giá' })
  minimumOrderQuantitySnapshot!: number;

  @ApiProperty({ description: 'Thành tiền dòng sản phẩm (VND)' })
  lineSubtotalVnd!: number;

  @ApiProperty({ enum: CheckoutType, description: 'Trạng thái khả dụng tại thời điểm preview' })
  availabilityAtPreview!: CheckoutType;

  @ApiProperty({ description: 'ID dòng giỏ hàng nguồn tại thời điểm preview', nullable: true, required: false })
  sourceCartItemId?: string | null;

  @ApiProperty({ description: 'Thời điểm cập nhật dòng giỏ hàng nguồn tại thời điểm preview (ISO string)', nullable: true, required: false })
  sourceCartItemUpdatedAt?: string | null;
}

export class QuoteVendorGroupResponseDto {
  @ApiProperty({ description: 'ID nhóm theo nhà cung cấp' })
  id!: string;

  @ApiProperty({ description: 'ID nhà cung cấp' })
  vendorId!: string;

  @ApiProperty({ description: 'Tên hiển thị của nhà cung cấp' })
  vendorDisplayName!: string;

  @ApiProperty({ description: 'Tiền hàng của nhà cung cấp này (VND)' })
  merchandiseSubtotalVnd!: number;

  @ApiProperty({ description: 'Phí vận chuyển phân bổ cho nhà cung cấp này (VND)' })
  shippingFeeVnd!: number;

  @ApiProperty({ description: 'Tổng tiền phải trả cho nhóm nhà cung cấp này (VND)' })
  totalVnd!: number;

  @ApiProperty({ type: [QuoteItemResponseDto], description: 'Các sản phẩm thuộc nhà cung cấp này' })
  items!: QuoteItemResponseDto[];
}

export class CheckoutQuoteResponseDto {
  @ApiProperty({ description: 'ID báo giá thanh toán (Checkout Quote ID)' })
  id!: string;

  @ApiProperty({ description: 'ID người mua sở hữu báo giá' })
  buyerId!: string;

  @ApiProperty({ enum: CheckoutType, description: 'Loại báo giá đơn hàng (IN_STOCK hoặc PREORDER)' })
  checkoutType!: CheckoutType;

  @ApiProperty({ type: DeliveryAddressDto, description: 'Snapshot thông tin địa chỉ giao hàng' })
  deliveryAddress!: DeliveryAddressDto;

  @ApiProperty({ description: 'Tổng tiền hàng trước ship (VND)' })
  merchandiseSubtotalVnd!: number;

  @ApiProperty({ description: 'Tổng phí vận chuyển của tất cả các nhóm Vendor (VND)' })
  shippingFeeVnd!: number;

  @ApiProperty({ description: 'Tổng cộng giá trị báo giá (VND)' })
  totalVnd!: number;

  @ApiProperty({ description: 'Thời điểm báo giá hết hiệu lực (ISO string)' })
  expiresAt!: string;

  @ApiProperty({ description: 'Thời điểm báo giá đã được chuyển thành đơn hàng', nullable: true })
  consumedAt!: string | null;

  @ApiProperty({ description: 'Báo giá đã hết hạn hay chưa' })
  isExpired!: boolean;

  @ApiProperty({ description: 'Báo giá đã được tạo thành đơn hàng hay chưa' })
  isConsumed!: boolean;

  @ApiProperty({ type: [QuoteVendorGroupResponseDto], description: 'Phân nhóm theo từng nhà cung cấp' })
  vendorGroups!: QuoteVendorGroupResponseDto[];

  @ApiProperty({ type: [QuoteItemResponseDto], description: 'Toàn bộ các dòng sản phẩm trong báo giá' })
  items!: QuoteItemResponseDto[];
}

export class CheckoutPreviewResponseDto {
  @ApiProperty({ type: [CheckoutQuoteResponseDto], description: 'Danh sách các báo giá độc lập được tạo (tách riêng IN_STOCK và PREORDER nếu có)' })
  quotes!: CheckoutQuoteResponseDto[];

  @ApiProperty({ description: 'Tổng số báo giá được sinh ra' })
  totalQuotes!: number;
}

export class CheckoutQuotePaginationResponseDto {
  @ApiProperty({ type: [CheckoutQuoteResponseDto], description: 'Danh sách báo giá thanh toán' })
  items!: CheckoutQuoteResponseDto[];

  @ApiProperty({ description: 'Tổng số bản ghi thỏa mãn điều kiện lọc', example: 12 })
  total!: number;

  @ApiProperty({ description: 'Trang hiện tại', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Số bản ghi trên mỗi trang', example: 10 })
  limit!: number;

  @ApiProperty({ description: 'Tổng số trang', example: 2 })
  totalPages!: number;
}

