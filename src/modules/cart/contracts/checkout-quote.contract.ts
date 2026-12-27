import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { CheckoutType, ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { unitPriceFor } from '../../products/price-tiers.js';
import { VendorEligibilityService } from '../../vendor-eligibility/vendor-eligibility.service.js';
import type { DeliveryAddressDto } from '../dto/checkout.dto.js';

export type PrismaTransactionClient = Prisma.TransactionClient;

export interface ContractQuoteItem {
  id: string;
  quoteId: string;
  vendorGroupId: string;
  productId: string;
  vendorId: string;
  publishedRevisionId: string;
  productNameSnapshot: string;
  saleUnitSnapshot: SaleUnit;
  unitPriceVnd: number;
  quantity: Prisma.Decimal;
  minimumOrderQuantitySnapshot: Prisma.Decimal;
  lineSubtotalVnd: number;
  availabilityAtPreview: CheckoutType;
  preorderLeadDaysAtOrder?: number | null;
  sourceCartItemId?: string | null;
  sourceCartItemUpdatedAt?: Date | null;
}

export interface ContractQuoteVendorGroup {
  id: string;
  quoteId: string;
  vendorId: string;
  vendorDisplayName: string;
  merchandiseSubtotalVnd: number;
  shippingFeeVnd: number;
  totalVnd: number;
  items: ContractQuoteItem[];
}

export interface ContractCheckoutQuote {
  id: string;
  buyerId: string;
  checkoutType: CheckoutType;
  deliveryAddress: DeliveryAddressDto;
  merchandiseSubtotalVnd: number;
  shippingFeeVnd: number;
  totalVnd: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
  recurringOccurrenceId?: string | null;
  vendorGroups: ContractQuoteVendorGroup[];
  items: ContractQuoteItem[];
}

@Injectable()
export class CheckoutQuoteContractService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: VendorEligibilityService,
  ) {}

  /**
   * Đọc chi tiết CheckoutQuote theo ID và tùy chọn kiểm tra quyền sở hữu của Buyer.
   */
  async getQuoteById(
    quoteId: string,
    buyerId?: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ): Promise<ContractCheckoutQuote> {
    const quote = await client.checkoutQuote.findUnique({
      where: { id: quoteId },
      include: {
        vendorGroups: {
          include: {
            vendor: { select: { id: true, displayName: true } },
            items: true,
          },
        },
        items: true,
      },
    });

    if (!quote) {
      throw new AppException(ErrorCode.CHECKOUT_QUOTE_NOT_FOUND, 'Không tìm thấy báo giá thanh toán', HttpStatus.NOT_FOUND);
    }

    if (buyerId && quote.buyerId !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền truy cập báo giá này', HttpStatus.FORBIDDEN);
    }

    return this.mapContractQuote(quote);
  }

  /**
   * Dành cho Module 5: Xác thực tính toàn vẹn của CheckoutQuote trước khi tạo đơn hàng (trong cùng transaction).
   * Kiểm tra:
   * 1. Quyền sở hữu của Buyer
   * 2. Báo giá chưa bị sử dụng (consumedAt == null)
   * 3. Báo giá chưa hết hạn (now <= expiresAt)
   * 4. Sản phẩm còn ACTIVE, category active, publishedRevisionId khớp và giá chưa đổi
   * 5. Điều kiện bán của Vendor vẫn hợp lệ
   * 6. Phân loại loại đơn IN_STOCK/PREORDER không bị thay đổi ngầm
   */
  async validateQuoteForOrderCreation(
    quoteId: string,
    buyerId: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ): Promise<ContractCheckoutQuote> {
    const quote = await this.getQuoteById(quoteId, buyerId, client);
    const now = new Date();

    if (quote.consumedAt) {
      throw new AppException(ErrorCode.CONFLICT, 'Báo giá này đã được sử dụng để tạo đơn hàng', HttpStatus.CONFLICT);
    }

    if (now > quote.expiresAt) {
      throw new AppException(ErrorCode.CHECKOUT_QUOTE_EXPIRED, 'Báo giá đã hết hạn hiệu lực, vui lòng tạo preview mới', HttpStatus.GONE);
    }

    // Revalidate từng item với trạng thái sản phẩm và tồn kho hiện hành
    for (const item of quote.items) {
      const product = await client.product.findUnique({
        where: { id: item.productId },
        include: {
          vendor: { select: { id: true, userId: true } },
          publishedRevision: { include: { category: true } },
          inventory: true,
        },
      });

      if (!product || product.visibility !== ProductVisibility.ACTIVE || !product.publishedRevision) {
        throw new AppException(
          ErrorCode.PRODUCT_NOT_AVAILABLE,
          `Sản phẩm "${item.productNameSnapshot}" hiện không còn khả dụng để bán`,
          HttpStatus.CONFLICT,
        );
      }

      if (!product.publishedRevision.category.isActive) {
        throw new AppException(
          ErrorCode.PRODUCT_NOT_AVAILABLE,
          `Danh mục của sản phẩm "${item.productNameSnapshot}" đã ngừng hoạt động`,
          HttpStatus.CONFLICT,
        );
      }

      // Kiểm tra revision và giá đã duyệt
      if (product.publishedRevisionId !== item.publishedRevisionId) {
        throw new AppException(
          ErrorCode.CHECKOUT_REVALIDATION_REQUIRED,
          `Sản phẩm "${item.productNameSnapshot}" đã có phiên bản cập nhật mới, vui lòng preview lại`,
          HttpStatus.CONFLICT,
        );
      }

      const currentUnitPriceVnd = unitPriceFor(product.publishedRevision, item.quantity);
      if (currentUnitPriceVnd !== item.unitPriceVnd) {
        throw new AppException(
          ErrorCode.PRODUCT_PRICE_CHANGED,
          `Giá của sản phẩm "${item.productNameSnapshot}" đã thay đổi từ ${item.unitPriceVnd} thành ${currentUnitPriceVnd}`,
          HttpStatus.CONFLICT,
        );
      }

      // Kiểm tra tư cách bán của Vendor
      const elig = await this.eligibility.getEligibility(product.vendor.userId);
      if (!elig.eligible) {
        throw new AppException(
          ErrorCode.VENDOR_NOT_ELIGIBLE,
          `Nhà cung cấp của sản phẩm "${item.productNameSnapshot}" hiện không đủ điều kiện bán hàng`,
          HttpStatus.FORBIDDEN,
        );
      }

      // Kiểm tra tồn kho khả dụng hiện hành bằng Decimal chính xác
      const onHandDec = product.inventory?.onHandQuantity
        ? new Prisma.Decimal(product.inventory.onHandQuantity)
        : new Prisma.Decimal(0);
      const reservedDec = product.inventory?.reservedQuantity
        ? new Prisma.Decimal(product.inventory.reservedQuantity)
        : new Prisma.Decimal(0);
      const availableDec = onHandDec.sub(reservedDec);
      const reqQtyDec = new Prisma.Decimal(item.quantity);

      if (quote.checkoutType === CheckoutType.IN_STOCK) {
        if (availableDec.lt(reqQtyDec)) {
          throw new AppException(
            ErrorCode.INSUFFICIENT_STOCK,
            `Sản phẩm "${item.productNameSnapshot}" không còn đủ tồn kho khả dụng (còn ${availableDec.gt(0) ? availableDec.toString() : '0'}, yêu cầu ${reqQtyDec.toString()})`,
            HttpStatus.CONFLICT,
          );
        }
      } else {
        // PREORDER
        if (!product.preorderEnabled) {
          throw new AppException(
            ErrorCode.PREORDER_NOT_SUPPORTED,
            `Sản phẩm "${item.productNameSnapshot}" hiện đã tắt tính năng đặt hàng trước`,
            HttpStatus.CONFLICT,
          );
        }
        item.preorderLeadDaysAtOrder = product.preorderLeadDays;
        const groupedItem = quote.vendorGroups.flatMap((group) => group.items).find((entry) => entry.id === item.id);
        if (groupedItem) groupedItem.preorderLeadDaysAtOrder = product.preorderLeadDays;
      }
    }

    return quote;
  }

  /**
   * Đánh dấu CheckoutQuote đã được sử dụng nguyên tử trong transaction tạo đơn hàng.
   */
  async markQuoteConsumed(
    quoteId: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ): Promise<void> {
    const updated = await client.checkoutQuote.updateMany({
      where: { id: quoteId, consumedAt: null },
      data: { consumedAt: new Date() },
    });

    if (updated.count === 0) {
      throw new AppException(
        ErrorCode.CONFLICT,
        'Báo giá đã được sử dụng hoặc không thể cập nhật trạng thái',
        HttpStatus.CONFLICT,
      );
    }
  }

  private mapContractQuote(raw: any): ContractCheckoutQuote {
    return {
      id: raw.id,
      buyerId: raw.buyerId,
      checkoutType: raw.checkoutType,
      deliveryAddress: raw.deliveryAddressSnapshot as unknown as DeliveryAddressDto,
      merchandiseSubtotalVnd: Number(raw.merchandiseSubtotalVnd),
      shippingFeeVnd: Number(raw.shippingFeeVnd),
      totalVnd: Number(raw.totalVnd),
      expiresAt: raw.expiresAt,
      consumedAt: raw.consumedAt,
      createdAt: raw.createdAt,
      recurringOccurrenceId: raw.recurringOccurrenceId ?? null,
      vendorGroups: (raw.vendorGroups || []).map((vg: any) => ({
        id: vg.id,
        quoteId: vg.quoteId,
        vendorId: vg.vendorId,
        vendorDisplayName: vg.vendor?.displayName || 'Nhà cung cấp',
        merchandiseSubtotalVnd: Number(vg.merchandiseSubtotalVnd),
        shippingFeeVnd: Number(vg.shippingFeeVnd),
        totalVnd: Number(vg.totalVnd),
        items: (vg.items || []).map((it: any) => ({
          id: it.id,
          quoteId: it.quoteId,
          vendorGroupId: it.vendorGroupId,
          productId: it.productId,
          vendorId: it.vendorId,
          publishedRevisionId: it.publishedRevisionId,
          productNameSnapshot: it.productNameSnapshot,
          saleUnitSnapshot: it.saleUnitSnapshot,
          unitPriceVnd: Number(it.unitPriceVnd),
          quantity: it.quantity,
          minimumOrderQuantitySnapshot: it.minimumOrderQuantitySnapshot,
          lineSubtotalVnd: Number(it.lineSubtotalVnd),
          availabilityAtPreview: it.availabilityAtPreview,
          sourceCartItemId: it.sourceCartItemId ?? null,
          sourceCartItemUpdatedAt: it.sourceCartItemUpdatedAt ?? null,
        })),
      })),
      items: (raw.items || []).map((it: any) => ({
        id: it.id,
        quoteId: it.quoteId,
        vendorGroupId: it.vendorGroupId,
        productId: it.productId,
        vendorId: it.vendorId,
        publishedRevisionId: it.publishedRevisionId,
        productNameSnapshot: it.productNameSnapshot,
        saleUnitSnapshot: it.saleUnitSnapshot,
        unitPriceVnd: Number(it.unitPriceVnd),
        quantity: it.quantity,
        minimumOrderQuantitySnapshot: it.minimumOrderQuantitySnapshot,
        lineSubtotalVnd: Number(it.lineSubtotalVnd),
        availabilityAtPreview: it.availabilityAtPreview,
        sourceCartItemId: it.sourceCartItemId ?? null,
        sourceCartItemUpdatedAt: it.sourceCartItemUpdatedAt ?? null,
      })),
    };
  }
}
