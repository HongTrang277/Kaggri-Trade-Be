import { ApiProperty } from '@nestjs/swagger';
import { SaleUnit } from '../../../generated/prisma/enums.js';

export class CartItemVendorDto {
  @ApiProperty({ description: 'ID định danh nhà cung cấp' })
  id!: string;

  @ApiProperty({ description: 'Tên hiển thị công khai của nhà cung cấp' })
  displayName!: string;
}

export class CartItemResponseDto {
  @ApiProperty({ description: 'ID dòng trong giỏ hàng' })
  id!: string;

  @ApiProperty({ description: 'ID sản phẩm' })
  productId!: string;

  @ApiProperty({ description: 'Tên sản phẩm tại revision được duyệt hiện hành' })
  productName!: string;

  @ApiProperty({ description: 'Slug sản phẩm' })
  slug!: string;

  @ApiProperty({ description: 'Đường dẫn ảnh đại diện', nullable: true })
  mainImageUrl!: string | null;

  @ApiProperty({ enum: SaleUnit, description: 'Đơn vị bán' })
  saleUnit!: SaleUnit;

  @ApiProperty({ description: 'Đơn giá VND được duyệt hiện hành' })
  unitPriceVnd!: number;

  @ApiProperty({ description: 'Số lượng đặt hàng tối thiểu (MOQ)' })
  minimumOrderQuantity!: number;

  @ApiProperty({ description: 'Số lượng người mua chọn' })
  quantity!: number;

  @ApiProperty({ description: 'Tạm tính dòng hàng (VND) = unitPriceVnd * quantity làm tròn nửa lên' })
  lineSubtotalVnd!: number;

  @ApiProperty({ type: CartItemVendorDto, description: 'Thông tin nhà cung cấp' })
  vendor!: CartItemVendorDto;

  @ApiProperty({ description: 'Tồn kho khả dụng thực tế hiện tại (onHand - reserved)' })
  availableQuantity!: number;

  @ApiProperty({ description: 'Sản phẩm có cho phép đặt trước khi hết hàng không' })
  preorderEnabled!: boolean;

  @ApiProperty({ description: 'Số ngày chuẩn bị hàng khi đặt trước', nullable: true })
  preorderLeadDays!: number | null;

  @ApiProperty({ enum: ['IN_STOCK', 'PREORDER', 'UNAVAILABLE'], description: 'Phân loại tình trạng khả dụng' })
  availability!: 'IN_STOCK' | 'PREORDER' | 'UNAVAILABLE';

  @ApiProperty({ description: 'Dòng hàng có đủ điều kiện để tiến hành checkout preview không' })
  isValidForCheckout!: boolean;

  @ApiProperty({ type: [String], description: 'Danh sách các vấn đề nếu dòng hàng không hợp lệ' })
  validationIssues!: string[];
}

export class CartResponseDto {
  @ApiProperty({ description: 'ID giỏ hàng' })
  id!: string;

  @ApiProperty({ description: 'ID người mua sở hữu giỏ hàng' })
  buyerId!: string;

  @ApiProperty({ type: [CartItemResponseDto], description: 'Danh sách các dòng hàng trong giỏ' })
  items!: CartItemResponseDto[];

  @ApiProperty({ description: 'Tổng số dòng sản phẩm trong giỏ' })
  totalItems!: number;

  @ApiProperty({ description: 'Số lượng nhà cung cấp riêng biệt trong giỏ' })
  totalVendors!: number;

  @ApiProperty({ description: 'Ước tính tổng tiền hàng hợp lệ (VND)' })
  estimatedMerchandiseSubtotalVnd!: number;
}
