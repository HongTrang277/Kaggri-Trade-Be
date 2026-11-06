import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { VendorEligibilityService } from '../../vendor-eligibility/vendor-eligibility.service.js';
import type { AddToCartDto, UpdateCartItemDto } from '../dto/cart.dto.js';
import type { CartItemResponseDto, CartResponseDto } from '../dto/cart-response.dto.js';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: VendorEligibilityService,
  ) {}

  /**
   * Lấy hoặc tạo mới giỏ hàng duy nhất cho Buyer.
   */
  async getOrCreateCart(buyerId: string) {
    let cart = await this.prisma.cart.findUnique({
      where: { buyerId },
    });

    if (!cart) {
      cart = await this.prisma.cart.create({
        data: { buyerId },
      });
    }

    return cart;
  }

  /**
   * Xem toàn bộ giỏ hàng của Buyer hiện tại kèm revalidation sản phẩm, giá, tồn kho và các vấn đề khả dụng.
   */
  async getCart(buyerId: string): Promise<CartResponseDto> {
    const cart = await this.getOrCreateCart(buyerId);

    const items = await this.prisma.cartItem.findMany({
      where: { cartId: cart.id },
      include: {
        product: {
          include: {
            vendor: { select: { id: true, displayName: true, userId: true } },
            publishedRevision: {
              include: {
                category: true,
                images: { where: { isMain: true }, take: 1 },
              },
            },
            inventory: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const mappedItems: CartItemResponseDto[] = [];
    let estimatedMerchandiseSubtotalVnd = 0;
    const vendorIdSet = new Set<string>();

    for (const item of items) {
      const p = item.product;
      const rev = p.publishedRevision;
      const vendor = p.vendor;
      const issues: string[] = [];

      vendorIdSet.add(vendor.id);

      // Thông tin cơ bản
      const productName = rev?.name || 'Sản phẩm không khả dụng';
      const slug = p.slug;
      const mainImageUrl = rev?.images?.[0]?.storageKey ? `/api/v1/products/${p.id}/images/${rev.images[0].id}` : null;
      const saleUnit = rev?.saleUnit || SaleUnit.PIECE;
      const unitPriceVnd = rev?.unitPriceVnd || 0;
      const moq = rev?.minimumOrderQuantity ? Number(rev.minimumOrderQuantity) : 1;
      const qty = Number(item.quantity);

      // Tính tiền dòng sản phẩm làm tròn HALF_UP
      const lineSubtotal = new Prisma.Decimal(unitPriceVnd)
        .times(new Prisma.Decimal(qty))
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
        .toNumber();

      // Kiểm tra tồn kho khả dụng
      const onHand = p.inventory?.onHandQuantity ? Number(p.inventory.onHandQuantity) : 0;
      const reserved = p.inventory?.reservedQuantity ? Number(p.inventory.reservedQuantity) : 0;
      const availableQuantity = Math.max(0, onHand - reserved);

      // Kiểm tra đơn vị bán và độ chính xác
      const precisionValid = this.validateQuantityPrecision(saleUnit, qty);
      if (!precisionValid) {
        issues.push('INVALID_UNIT_PRECISION');
      }

      // Kiểm tra MOQ
      if (qty < moq) {
        issues.push('MINIMUM_ORDER_QUANTITY_NOT_MET');
      }

      // Kiểm tra trạng thái sản phẩm và danh mục
      if (p.visibility !== ProductVisibility.ACTIVE || !rev) {
        issues.push('PRODUCT_NOT_AVAILABLE');
      } else if (!rev.category.isActive) {
        issues.push('CATEGORY_INACTIVE');
      }

      // Kiểm tra tư cách bán của Vendor
      const elig = await this.eligibility.getEligibility(vendor.userId);
      if (!elig.eligible) {
        issues.push('VENDOR_NOT_ELIGIBLE');
      }

      // Phân loại khả dụng
      let availability: 'IN_STOCK' | 'PREORDER' | 'UNAVAILABLE' = 'UNAVAILABLE';
      if (!issues.some((i) => ['PRODUCT_NOT_AVAILABLE', 'CATEGORY_INACTIVE', 'VENDOR_NOT_ELIGIBLE'].includes(i))) {
        if (availableQuantity >= qty) {
          availability = 'IN_STOCK';
        } else if (p.preorderEnabled) {
          availability = 'PREORDER';
        } else {
          availability = 'UNAVAILABLE';
          issues.push('INSUFFICIENT_STOCK_AND_PREORDER_DISABLED');
        }
      }

      const isValidForCheckout = issues.length === 0;
      if (isValidForCheckout) {
        estimatedMerchandiseSubtotalVnd += lineSubtotal;
      }

      mappedItems.push({
        id: item.id,
        productId: p.id,
        productName,
        slug,
        mainImageUrl,
        saleUnit,
        unitPriceVnd,
        minimumOrderQuantity: moq,
        quantity: qty,
        lineSubtotalVnd: lineSubtotal,
        vendor: {
          id: vendor.id,
          displayName: vendor.displayName || 'Nhà cung cấp',
        },
        availableQuantity,
        preorderEnabled: p.preorderEnabled,
        preorderLeadDays: p.preorderLeadDays,
        availability,
        isValidForCheckout,
        validationIssues: issues,
      });
    }

    return {
      id: cart.id,
      buyerId,
      items: mappedItems,
      totalItems: mappedItems.length,
      totalVendors: vendorIdSet.size,
      estimatedMerchandiseSubtotalVnd,
    };
  }

  /**
   * Thêm sản phẩm vào giỏ hàng. Nếu sản phẩm đã tồn tại thì cộng dồn số lượng.
   */
  async addToCart(buyerId: string, dto: AddToCartDto): Promise<CartResponseDto> {
    const product = await this.prisma.product.findUnique({
      where: { id: dto.productId },
      include: {
        vendor: { select: { id: true, userId: true } },
        publishedRevision: { include: { category: true } },
      },
    });

    if (!product || product.visibility !== ProductVisibility.ACTIVE || !product.publishedRevision) {
      throw new AppException(ErrorCode.PRODUCT_NOT_AVAILABLE, 'Sản phẩm không tồn tại hoặc chưa khả dụng để mua', HttpStatus.BAD_REQUEST);
    }

    if (!product.publishedRevision.category.isActive) {
      throw new AppException(ErrorCode.CATEGORY_NOT_FOUND, 'Danh mục sản phẩm không hoạt động', HttpStatus.BAD_REQUEST);
    }

    // Kiểm tra tư cách bán
    await this.eligibility.assertCanSell(product.vendor.userId);

    const cart = await this.getOrCreateCart(buyerId);
    const existing = await this.prisma.cartItem.findUnique({
      where: {
        cartId_productId: {
          cartId: cart.id,
          productId: dto.productId,
        },
      },
    });

    const newQuantity = existing ? Number(existing.quantity) + dto.quantity : dto.quantity;

    if (!this.validateQuantityPrecision(product.publishedRevision.saleUnit, newQuantity)) {
      throw new AppException(
        ErrorCode.INVALID_QUANTITY,
        `Đơn vị ${product.publishedRevision.saleUnit} yêu cầu số lượng nguyên`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (existing) {
      await this.prisma.cartItem.update({
        where: { id: existing.id },
        data: { quantity: new Prisma.Decimal(newQuantity) },
      });
    } else {
      await this.prisma.cartItem.create({
        data: {
          cartId: cart.id,
          productId: dto.productId,
          quantity: new Prisma.Decimal(newQuantity),
        },
      });
    }

    return this.getCart(buyerId);
  }

  /**
   * Cập nhật số lượng của một dòng sản phẩm trong giỏ hàng.
   */
  async updateCartItem(buyerId: string, itemId: string, dto: UpdateCartItemDto): Promise<CartResponseDto> {
    const cart = await this.getOrCreateCart(buyerId);

    const item = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cartId: cart.id },
      include: {
        product: {
          include: { publishedRevision: true },
        },
      },
    });

    if (!item) {
      throw new AppException(ErrorCode.CART_ITEM_NOT_FOUND, 'Không tìm thấy dòng sản phẩm trong giỏ hàng', HttpStatus.NOT_FOUND);
    }

    const saleUnit = item.product.publishedRevision?.saleUnit || SaleUnit.KG;
    if (!this.validateQuantityPrecision(saleUnit, dto.quantity)) {
      throw new AppException(
        ErrorCode.INVALID_QUANTITY,
        `Đơn vị ${saleUnit} yêu cầu số lượng nguyên`,
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.prisma.cartItem.update({
      where: { id: itemId },
      data: { quantity: new Prisma.Decimal(dto.quantity) },
    });

    return this.getCart(buyerId);
  }

  /**
   * Gỡ bỏ một dòng sản phẩm khỏi giỏ hàng.
   */
  async removeCartItem(buyerId: string, itemId: string): Promise<CartResponseDto> {
    const cart = await this.getOrCreateCart(buyerId);

    const item = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cartId: cart.id },
    });

    if (!item) {
      throw new AppException(ErrorCode.CART_ITEM_NOT_FOUND, 'Không tìm thấy dòng sản phẩm trong giỏ hàng', HttpStatus.NOT_FOUND);
    }

    await this.prisma.cartItem.delete({
      where: { id: itemId },
    });

    return this.getCart(buyerId);
  }

  /**
   * Xóa toàn bộ giỏ hàng của Buyer.
   */
  async clearCart(buyerId: string): Promise<CartResponseDto> {
    const cart = await this.getOrCreateCart(buyerId);

    await this.prisma.cartItem.deleteMany({
      where: { cartId: cart.id },
    });

    return this.getCart(buyerId);
  }

  /**
   * Kiểm tra độ chính xác của số lượng theo SaleUnit:
   * - KG: cho phép số thập phân tối đa 3 chữ số sau dấu phẩy.
   * - BAG, BOX, BUNCH, PIECE: bắt buộc phải là số nguyên.
   */
  validateQuantityPrecision(unit: SaleUnit, quantity: number): boolean {
    if (quantity <= 0) return false;
    if (unit === SaleUnit.KG) {
      const dec = new Prisma.Decimal(quantity);
      return dec.decimalPlaces() <= 3;
    }
    return Number.isInteger(quantity);
  }
}
