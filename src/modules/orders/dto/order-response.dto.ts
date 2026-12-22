import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CheckoutType,
  DebtPaymentMode,
  OrderFinancialStatus,
  ParentOrderStatus,
  PaymentStatus,
  SaleUnit,
  VendorOrderStatus,
} from '../../../generated/prisma/enums.js';
import { DeliveryAddressDto } from '../../cart/dto/checkout.dto.js';

export class OrderItemResponseDto {
  @ApiProperty({ description: 'ID dòng sản phẩm trong đơn' })
  id!: string;

  @ApiProperty({ description: 'ID sản phẩm' })
  productId!: string;

  @ApiProperty({ description: 'Tên sản phẩm snapshot tại thời điểm đặt' })
  productNameSnapshot!: string;

  @ApiProperty({ enum: SaleUnit, description: 'Đơn vị bán' })
  saleUnitSnapshot!: SaleUnit;

  @ApiProperty({ description: 'Đơn giá snapshot (VND)' })
  unitPriceVnd!: number;

  @ApiProperty({ description: 'Số lượng mua' })
  quantity!: number;

  @ApiProperty({ description: 'Thành tiền dòng (VND)' })
  lineSubtotalVnd!: number;
}

export class VendorOrderResponseDto {
  @ApiProperty({ description: 'ID đơn hàng con của Vendor' })
  id!: string;

  @ApiProperty({ description: 'Mã định danh đơn con', example: 'VO-20261106-ABCD1-01' })
  orderNumber!: string;

  @ApiProperty({ description: 'ID nhà cung cấp' })
  vendorId!: string;

  @ApiProperty({ description: 'Tên hiển thị của nhà cung cấp' })
  vendorDisplayName!: string;

  @ApiProperty({required:false})
  trackingCode?: string | null;

  @ApiProperty({required:false})
  createdAt?: string;

  @ApiProperty({required:false})
  paymentStatus?: string;

  @ApiProperty({required:false})
  deliveryProvince?: string;

  @ApiProperty({ enum: VendorOrderStatus, description: 'Trạng thái xử lý của đơn con' })
  status!: VendorOrderStatus;

  @ApiProperty({ description: 'Tiền hàng của đơn con (VND)' })
  merchandiseSubtotalVnd!: number;

  @ApiProperty({ description: 'Phí vận chuyển của đơn con (VND)' })
  shippingFeeVnd!: number;

  @ApiProperty({ description: 'Tổng tiền đơn con (VND)' })
  totalVnd!: number;

  @ApiPropertyOptional({ description: 'Thời điểm Vendor xác nhận đơn đặt trước', nullable: true })
  confirmedAt?: string | null;

  @ApiPropertyOptional({ description: 'Lý do từ chối (nếu có)', nullable: true })
  rejectionReason?: string | null;

  @ApiPropertyOptional({ description: 'Thời điểm dự kiến có hàng (cho preorder)', nullable: true })
  estimatedReadyAt?: string | null;

  @ApiPropertyOptional({ description: 'Ghi chú của Vendor', nullable: true })
  vendorNote?: string | null;

  @ApiPropertyOptional({ enum: DebtPaymentMode, description: 'Hình thức thanh toán' })
  paymentMode?: DebtPaymentMode;

  @ApiPropertyOptional({ enum: OrderFinancialStatus, description: 'Trạng thái xác nhận tài chính' })
  financialStatus?: OrderFinancialStatus;

  @ApiPropertyOptional({ description: 'Tiền hàng phải trả trước (VND)' })
  requiredUpfrontGoodsVnd?: number;

  @ApiPropertyOptional({ description: 'Tổng tiền phải trả ngay gồm cước (VND)' })
  requiredUpfrontTotalVnd?: number;

  @ApiPropertyOptional({ description: 'Phần tiền hàng mua chịu / trả khi nhận (VND)' })
  creditAmountVnd?: number;

  @ApiPropertyOptional({ description: 'Thời điểm giao vận chuyển', nullable: true })
  shippedAt?: string | null;

  @ApiPropertyOptional({ description: 'Thời điểm giao tới nơi', nullable: true })
  deliveredAt?: string | null;

  @ApiPropertyOptional({ description: 'Thời điểm nghiệm thu', nullable: true })
  acceptedAt?: string | null;

  @ApiPropertyOptional({ description: 'Giá trị tiền hàng nghiệm thu (VND)', nullable: true })
  acceptedGoodsAmountVnd?: number | null;

  @ApiPropertyOptional({ description: 'Mã tham chiếu nghiệm thu', nullable: true })
  acceptanceRef?: string | null;

  @ApiProperty({ type: [OrderItemResponseDto], description: 'Danh sách sản phẩm thuộc đơn con' })
  items!: OrderItemResponseDto[];
}

export class ParentOrderResponseDto {
  @ApiProperty({ description: 'ID đơn hàng cha' })
  id!: string;

  @ApiProperty({ description: 'Mã đơn hàng cha', example: 'PO-20261106-ABCD1' })
  orderNumber!: string;

  @ApiProperty({ description: 'ID người mua' })
  buyerId!: string;

  @ApiProperty({ enum: CheckoutType, description: 'Loại đơn hàng' })
  checkoutType!: CheckoutType;

  @ApiProperty({ enum: ParentOrderStatus, description: 'Trạng thái đơn hàng cha' })
  status!: ParentOrderStatus;

  @ApiProperty({ enum: PaymentStatus, description: 'Trạng thái thanh toán của đơn' })
  paymentStatus!: PaymentStatus;

  @ApiPropertyOptional({ enum: DebtPaymentMode, description: 'Hình thức thanh toán' })
  paymentMode?: DebtPaymentMode;

  @ApiPropertyOptional({ enum: OrderFinancialStatus, description: 'Trạng thái xác nhận tài chính' })
  financialStatus?: OrderFinancialStatus;

  @ApiPropertyOptional({ description: 'ID phiên bản chính sách tín dụng', nullable: true })
  policyVersionId?: string | null;

  @ApiProperty({ description: 'Tổng tiền hàng trước ship (VND)' })
  merchandiseSubtotalVnd!: number;

  @ApiProperty({ description: 'Tổng phí vận chuyển (VND)' })
  shippingFeeVnd!: number;

  @ApiProperty({ description: 'Tổng tiền thanh toán của đơn hàng (VND)' })
  totalVnd!: number;

  @ApiPropertyOptional({ description: 'Tổng tiền hàng trả trước (VND)' })
  requiredUpfrontGoodsVnd?: number;

  @ApiPropertyOptional({ description: 'Tổng số tiền phải trả ngay gồm phí ship (VND)' })
  requiredUpfrontTotalVnd?: number;

  @ApiPropertyOptional({ description: 'Tổng phần tiền hàng mua chịu / trả khi nghiệm thu (VND)' })
  creditAmountVnd?: number;

  @ApiProperty({ type: DeliveryAddressDto, description: 'Thông tin địa chỉ giao hàng snapshot' })
  deliveryAddress!: DeliveryAddressDto;

  @ApiPropertyOptional({ description: 'Hạn chót thanh toán (ISO string)', nullable: true })
  paymentExpiresAt?: string | null;

  @ApiPropertyOptional({ description: 'Hạn chót Vendor xác nhận nguồn cung (ISO string)', nullable: true })
  confirmationExpiresAt?: string | null;

  @ApiProperty({ description: 'Thời điểm tạo đơn (ISO string)' })
  createdAt!: string;

  @ApiProperty({ type: [VendorOrderResponseDto], description: 'Danh sách các đơn hàng con theo Vendor' })
  vendorOrders!: VendorOrderResponseDto[];
}

export class OrderStatusHistoryResponseDto {
  @ApiProperty({ description: 'ID bản ghi lịch sử' })
  id!: string;

  @ApiProperty({ description: 'Loại tác nhân thay đổi trạng thái (BUYER, VENDOR, ADMIN, SYSTEM)' })
  actorType!: string;

  @ApiProperty({ description: 'Trạng thái trước đó' })
  previousStatus!: string;

  @ApiProperty({ description: 'Trạng thái mới' })
  newStatus!: string;

  @ApiPropertyOptional({ description: 'Lý do thay đổi', nullable: true })
  reason?: string | null;

  @ApiProperty({ description: 'Thời điểm thay đổi (ISO string)' })
  createdAt!: string;
}

export class OrderPaginationResponseDto {
  @ApiProperty({ type: [ParentOrderResponseDto], description: 'Danh sách đơn hàng' })
  items!: ParentOrderResponseDto[];

  @ApiProperty({ description: 'Tổng số đơn hàng' })
  total!: number;

  @ApiProperty({ description: 'Trang hiện tại' })
  page!: number;

  @ApiProperty({ description: 'Số lượng mỗi trang' })
  limit!: number;

  @ApiProperty({ description: 'Tổng số trang' })
  totalPages!: number;
}

export class VendorOrderPaginationResponseDto {
  @ApiProperty({ type: [VendorOrderResponseDto], description: 'Danh sách đơn hàng của Vendor' })
  items!: VendorOrderResponseDto[];

  @ApiProperty({ description: 'Tổng số đơn hàng' })
  total!: number;

  @ApiProperty({ description: 'Trang hiện tại' })
  page!: number;

  @ApiProperty({ description: 'Số lượng mỗi trang' })
  limit!: number;

  @ApiProperty({ description: 'Tổng số trang' })
  totalPages!: number;
}
