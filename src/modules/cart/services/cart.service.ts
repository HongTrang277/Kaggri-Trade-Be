import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { unitPriceFor } from '../../products/price-tiers.js';
import { VendorEligibilityService } from '../../vendor-eligibility/vendor-eligibility.service.js';
import type { AddToCartDto, BulkDeleteCartItemsDto, BulkUpdateCartItemsDto, UpdateCartItemDto } from '../dto/cart.dto.js';
import type { CartItemResponseDto, CartResponseDto } from '../dto/cart-response.dto.js';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: VendorEligibilityService,
  ) {}

  /**
   * Lấy hoặc tạo mới giỏ hàng duy nhất cho Buyer (xử lý atomic upsert chống xung đột race condition).
   */
  async getOrCreateCart(buyerId: string) {
    return this.prisma.cart.upsert({
      where: { buyerId },
      create: { buyerId },
      update: {},
    });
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
      const moqDec = rev?.minimumOrderQuantity ? new Prisma.Decimal(rev.minimumOrderQuantity) : new Prisma.Decimal(1);
      const moq = moqDec.toNumber();
      const itemQtyDec = new Prisma.Decimal(item.quantity);
      const qty = itemQtyDec.toNumber();
      const unitPriceVnd = rev ? unitPriceFor(rev, itemQtyDec) : 0;

      // Tính tiền dòng sản phẩm làm tròn HALF_UP bằng Decimal chính xác
      const lineSubtotal = new Prisma.Decimal(unitPriceVnd)
        .times(itemQtyDec)
        .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
        .toNumber();

      // Kiểm tra tồn kho khả dụng bằng Decimal
      const onHandDec = p.inventory?.onHandQuantity
        ? new Prisma.Decimal(p.inventory.onHandQuantity)
        : new Prisma.Decimal(0);
      const reservedDec = p.inventory?.reservedQuantity
        ? new Prisma.Decimal(p.inventory.reservedQuantity)
        : new Prisma.Decimal(0);
      const availableDec = onHandDec.sub(reservedDec);
      const availableQuantityDec = availableDec.gt(0) ? availableDec : new Prisma.Decimal(0);
      const availableQuantity = availableQuantityDec.toNumber();

      // Kiểm tra đơn vị bán và độ chính xác
      const precisionValid = this.validateQuantityPrecision(saleUnit, itemQtyDec);
      if (!precisionValid) {
        issues.push('INVALID_UNIT_PRECISION');
      }

      // Kiểm tra MOQ
      if (itemQtyDec.lt(moqDec)) {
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
        if (availableQuantityDec.gte(itemQtyDec)) {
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
   * Thêm sản phẩm vào giỏ hàng.
   * Sử dụng atomic database upsert và increment trên Decimal field để chống race condition và sai số floating-point.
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

    const addQty = new Prisma.Decimal(dto.quantity);
    if (!this.validateQuantityPrecision(product.publishedRevision.saleUnit, addQty)) {
      throw new AppException(
        ErrorCode.INVALID_QUANTITY,
        `Đơn vị ${product.publishedRevision.saleUnit} yêu cầu số lượng nguyên hoặc tối đa 3 chữ số thập phân đối với KG`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const cart = await this.getOrCreateCart(buyerId);

    // Cập nhật cộng dồn nguyên tử tại database (ON CONFLICT DO UPDATE SET quantity = quantity + $addQty):
    // Đảm bảo không mất số lượng khi nhiều request chạy đồng thời và không bị sai số floating-point
    await this.prisma.cartItem.upsert({
      where: {
        cartId_productId: {
          cartId: cart.id,
          productId: dto.productId,
        },
      },
      create: {
        cartId: cart.id,
        productId: dto.productId,
        quantity: addQty,
      },
      update: {
        quantity: {
          increment: addQty,
        },
      },
    });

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
    const newQty = new Prisma.Decimal(dto.quantity);
    if (!this.validateQuantityPrecision(saleUnit, newQty)) {
      throw new AppException(
        ErrorCode.INVALID_QUANTITY,
        `Đơn vị ${saleUnit} yêu cầu số lượng nguyên hoặc tối đa 3 chữ số thập phân đối với KG`,
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.prisma.cartItem.update({
      where: { id: itemId },
      data: { quantity: newQty },
    });

    return this.getCart(buyerId);
  }

  /**
   * Cập nhật số lượng của nhiều dòng sản phẩm trong giỏ hàng cùng một lúc trong 1 transaction.
   */
  async bulkUpdateCartItems(buyerId: string, dto: BulkUpdateCartItemsDto): Promise<CartResponseDto> {
    const itemIds = dto.items.map((i) => i.itemId);
    if (new Set(itemIds).size !== itemIds.length) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Danh sách cập nhật chứa ID dòng trùng lặp', HttpStatus.BAD_REQUEST);
    }

    const cart = await this.getOrCreateCart(buyerId);
    const existingItems = await this.prisma.cartItem.findMany({
      where: { cartId: cart.id, id: { in: itemIds } },
      include: {
        product: {
          include: { publishedRevision: true },
        },
      },
    });

    if (existingItems.length !== itemIds.length) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Một hoặc nhiều dòng sản phẩm không thuộc giỏ hàng của bạn',
        HttpStatus.FORBIDDEN,
      );
    }

    const itemMap = new Map(existingItems.map((i) => [i.id, i]));

    // Validate precision cho từng item trước khi cập nhật
    for (const updateEntry of dto.items) {
      const existing = itemMap.get(updateEntry.itemId)!;
      const unit = existing.product.publishedRevision?.saleUnit || SaleUnit.PIECE;
      const dec = new Prisma.Decimal(updateEntry.quantity);
      if (!this.validateQuantityPrecision(unit, dec)) {
        throw new AppException(
          ErrorCode.INVALID_QUANTITY,
          `Số lượng ${updateEntry.quantity} không hợp lệ cho đơn vị ${unit}`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // Cập nhật toàn bộ trong một transaction duy nhất
    await this.prisma.$transaction(async (tx) => {
      for (const updateEntry of dto.items) {
        await tx.cartItem.update({
          where: { id: updateEntry.itemId },
          data: { quantity: new Prisma.Decimal(updateEntry.quantity) },
        });
      }
    });

    return this.getCart(buyerId);
  }

  /**
   * Xóa nhiều dòng sản phẩm được chọn khỏi giỏ hàng trong 1 transaction.
   */
  async bulkDeleteCartItems(buyerId: string, dto: BulkDeleteCartItemsDto): Promise<CartResponseDto> {
    if (new Set(dto.itemIds).size !== dto.itemIds.length) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Danh sách ID cần xóa chứa ID trùng lặp', HttpStatus.BAD_REQUEST);
    }

    const cart = await this.getOrCreateCart(buyerId);
    const existingItems = await this.prisma.cartItem.findMany({
      where: { cartId: cart.id, id: { in: dto.itemIds } },
      select: { id: true },
    });

    if (existingItems.length !== dto.itemIds.length) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Một hoặc nhiều dòng sản phẩm không thuộc giỏ hàng của bạn',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.cartItem.deleteMany({
        where: { cartId: cart.id, id: { in: dto.itemIds } },
      });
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
   * Kiểm tra độ chính xác của số lượng theo SaleUnit sử dụng Prisma.Decimal:
   * - KG: cho phép số thập phân tối đa 3 chữ số sau dấu phẩy.
   * - BAG, BOX, BUNCH, PIECE: bắt buộc phải là số nguyên.
   */
  validateQuantityPrecision(unit: SaleUnit, quantity: number | Prisma.Decimal): boolean {
    const dec = quantity instanceof Prisma.Decimal ? quantity : new Prisma.Decimal(quantity);
    if (dec.lte(0)) return false;
    if (unit === SaleUnit.KG) {
      return dec.decimalPlaces() <= 3;
    }
    return dec.isInteger();
  }
}

