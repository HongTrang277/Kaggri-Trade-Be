import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import { PrismaService } from '../../../database/prisma.service.js';
import { CheckoutType, ProductVisibility, SaleUnit } from '../../../generated/prisma/enums.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { unitPriceFor } from '../../products/price-tiers.js';
import { VendorEligibilityService } from '../../vendor-eligibility/vendor-eligibility.service.js';
import { type CheckoutPreviewDto, type DeliveryAddressDto, type ListQuotesQueryDto, QuoteFilterStatus } from '../dto/checkout.dto.js';
import type {
  CheckoutPreviewResponseDto,
  CheckoutQuotePaginationResponseDto,
  CheckoutQuoteResponseDto,
  QuoteItemResponseDto,
  QuoteVendorGroupResponseDto,
} from '../dto/checkout-response.dto.js';
import { SHIPPING_QUOTE_PROVIDER, type ShippingQuoteProvider } from './shipping-quote.provider.js';

const PRODUCT_INCLUDE = {
  vendor: { select: { id: true, displayName: true, userId: true } },
  publishedRevision: {
    include: { category: true, warehouse: { select: { district: true, province: { select: { name: true } } } } },
  },
  inventory: true,
} satisfies Prisma.ProductInclude;

type CheckoutProduct = Prisma.ProductGetPayload<{ include: typeof PRODUCT_INCLUDE }>;

interface PreparedItem {
  originProvince: string | null;
  originDistrict: string | null;
  packWeightKg: number | null;
  cartItemId: string | null;
  cartItemUpdatedAt?: Date | null;
  productId: string;
  vendorId: string;
  vendorDisplayName: string;
  publishedRevisionId: string;
  productNameSnapshot: string;
  saleUnitSnapshot: SaleUnit;
  unitPriceVnd: number;
  quantity: number;
  minimumOrderQuantitySnapshot: number;
  lineSubtotalVnd: number;
  availabilityAtPreview: CheckoutType;
}

interface PricedVendorGroup {
  vendorId: string;
  vendorDisplayName: string;
  items: PreparedItem[];
  merchandiseSubtotalVnd: number;
  shippingFeeVnd: number;
  totalVnd: number;
}

@Injectable()
export class CheckoutService {
  private readonly quoteTtlMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eligibility: VendorEligibilityService,
    @Inject(SHIPPING_QUOTE_PROVIDER) private readonly shippingProvider: ShippingQuoteProvider,
    config: ConfigService,
  ) {
    const ttl = config.get<string | number>('CHECKOUT_QUOTE_TTL_MINUTES');
    this.quoteTtlMinutes = ttl ? Number(ttl) : 15;
  }

  /**
   * Tạo CheckoutQuote(s) từ các dòng sản phẩm trong giỏ hàng.
   * Nếu giỏ hàng có cả IN_STOCK và PREORDER, hệ thống sẽ tách thành 2 báo giá độc lập.
   */
  async preview(buyerId: string, dto: CheckoutPreviewDto): Promise<CheckoutPreviewResponseDto> {
    const cart = await this.prisma.cart.findUnique({
      where: { buyerId },
    });

    if (!cart) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Giỏ hàng của bạn đang trống', HttpStatus.BAD_REQUEST);
    }

    let itemsToProcess;
    if (dto.cartItemIds && dto.cartItemIds.length > 0) {
      // Kiểm tra trùng lặp cartItemIds
      const uniqueIds = Array.from(new Set(dto.cartItemIds));
      if (uniqueIds.length !== dto.cartItemIds.length) {
        throw new AppException(ErrorCode.VALIDATION_ERROR, 'Danh sách dòng sản phẩm chứa ID trùng lặp', HttpStatus.BAD_REQUEST);
      }

      itemsToProcess = await this.prisma.cartItem.findMany({
        where: { id: { in: uniqueIds }, cartId: cart.id },
        include: { product: { include: PRODUCT_INCLUDE } },
      });

      if (itemsToProcess.length !== uniqueIds.length) {
        throw new AppException(
          ErrorCode.CART_ITEM_NOT_FOUND,
          'Một số dòng sản phẩm được chọn không tồn tại trong giỏ hàng của bạn',
          HttpStatus.BAD_REQUEST,
        );
      }
    } else {
      itemsToProcess = await this.prisma.cartItem.findMany({
        where: { cartId: cart.id },
        include: { product: { include: PRODUCT_INCLUDE } },
      });

      if (itemsToProcess.length === 0) {
        throw new AppException(ErrorCode.VALIDATION_ERROR, 'Giỏ hàng của bạn đang trống', HttpStatus.BAD_REQUEST);
      }
    }

    // Revalidate từng item và phân loại IN_STOCK / PREORDER
    const preparedItems: PreparedItem[] = [];

    for (const item of itemsToProcess) {
      preparedItems.push(await this.prepareItem(item.product, item.quantity, item));
    }

    // Nhóm theo CheckoutType: IN_STOCK và PREORDER, tính phí vận chuyển trước khi mở transaction
    const quoteDrafts = await Promise.all(
      [CheckoutType.IN_STOCK, CheckoutType.PREORDER]
        .map((type) => ({ type, items: preparedItems.filter((i) => i.availabilityAtPreview === type) }))
        .filter(({ items }) => items.length > 0)
        .map(async ({ type, items }) => ({ type, groups: await this.priceVendorGroups(items, dto.deliveryAddress) })),
    );

    const createdQuotes: CheckoutQuoteResponseDto[] = [];
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.quoteTtlMinutes * 60 * 1000);

    // Xử lý tạo Quote cho từng nhóm trong database transaction
    await this.prisma.$transaction(async (tx) => {
      for (const { type, groups } of quoteDrafts) {
        createdQuotes.push(await this.createQuoteRecord(tx, buyerId, type, groups, dto.deliveryAddress, expiresAt));
      }
    });

    return {
      quotes: createdQuotes,
      totalQuotes: createdQuotes.length,
    };
  }

  /**
   * Kiểm tra sản phẩm có thể đặt với số lượng này (chưa xét tồn kho). Dùng khi lập lịch định kỳ.
   */
  async assertOrderable(productId: string, quantity: number | Prisma.Decimal) {
    const product = await this.getProduct(productId);
    const rev = await this.assertSellable(product, new Prisma.Decimal(quantity));
    return { product, revision: rev };
  }

  /**
   * Kiểm tra sản phẩm theo giá và tồn kho hiện tại mà không tạo báo giá; ném lỗi nếu chưa đặt được.
   */
  async checkProduct(productId: string, quantity: number | Prisma.Decimal): Promise<void> {
    await this.prepareItem(await this.getProduct(productId), quantity);
  }

  /**
   * Tạo báo giá cho một kỳ giao của đơn định kỳ, lấy giá, tồn kho và phí vận chuyển tại thời điểm gọi.
   */
  async createRecurringQuote(
    buyerId: string,
    input: { occurrenceId: string; productId: string; quantity: Prisma.Decimal; deliveryAddress: DeliveryAddressDto },
  ): Promise<CheckoutQuoteResponseDto> {
    const item = await this.prepareItem(await this.getProduct(input.productId), input.quantity);
    const groups = await this.priceVendorGroups([item], input.deliveryAddress);
    const expiresAt = new Date(Date.now() + this.quoteTtlMinutes * 60 * 1000);
    return this.prisma.$transaction((tx) =>
      this.createQuoteRecord(tx, buyerId, item.availabilityAtPreview, groups, input.deliveryAddress, expiresAt, input.occurrenceId),
    );
  }

  /**
   * Đọc chi tiết báo giá theo ID.
   */
  async getQuote(buyerId: string, quoteId: string): Promise<CheckoutQuoteResponseDto> {
    const quote = await this.prisma.checkoutQuote.findUnique({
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

    if (quote.buyerId !== buyerId) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Bạn không có quyền truy cập báo giá này', HttpStatus.FORBIDDEN);
    }

    return this.mapQuoteRecord(quote);
  }

  /**
   * Danh sách báo giá của Buyer với phân trang và lọc trạng thái ACTIVE, EXPIRED, CONSUMED.
   */
  async listQuotes(buyerId: string, query: ListQuotesQueryDto): Promise<CheckoutQuotePaginationResponseDto> {
    const now = new Date();
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 10));
    const skip = (page - 1) * limit;

    const where: Prisma.CheckoutQuoteWhereInput = {
      buyerId,
    };

    if (query.status === QuoteFilterStatus.ACTIVE) {
      where.consumedAt = null;
      where.expiresAt = { gt: now };
    } else if (query.status === QuoteFilterStatus.EXPIRED) {
      where.consumedAt = null;
      where.expiresAt = { lte: now };
    } else if (query.status === QuoteFilterStatus.CONSUMED) {
      where.consumedAt = { not: null };
    }

    const [total, records] = await this.prisma.$transaction([
      this.prisma.checkoutQuote.count({ where }),
      this.prisma.checkoutQuote.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          vendorGroups: {
            include: {
              vendor: { select: { id: true, displayName: true } },
              items: true,
            },
          },
          items: true,
        },
      }),
    ]);

    const items = records.map((record) => this.mapQuoteRecord(record, now));

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private mapQuoteRecord(quote: any, now: Date = new Date()): CheckoutQuoteResponseDto {
    const isExpired = now > quote.expiresAt;
    const isConsumed = quote.consumedAt !== null;

    const vendorGroups: QuoteVendorGroupResponseDto[] = quote.vendorGroups.map((vg: any) => ({
      id: vg.id,
      vendorId: vg.vendorId,
      vendorDisplayName: vg.vendor?.displayName || 'Nhà cung cấp',
      merchandiseSubtotalVnd: Number(vg.merchandiseSubtotalVnd),
      shippingFeeVnd: Number(vg.shippingFeeVnd),
      totalVnd: Number(vg.totalVnd),
      items: vg.items.map((it: any) => this.mapQuoteItem(it)),
    }));

    const items: QuoteItemResponseDto[] = quote.items.map((it: any) => this.mapQuoteItem(it));

    return {
      id: quote.id,
      buyerId: quote.buyerId,
      checkoutType: quote.checkoutType,
      deliveryAddress: quote.deliveryAddressSnapshot as unknown as DeliveryAddressDto,
      merchandiseSubtotalVnd: Number(quote.merchandiseSubtotalVnd),
      shippingFeeVnd: Number(quote.shippingFeeVnd),
      totalVnd: Number(quote.totalVnd),
      expiresAt: quote.expiresAt.toISOString(),
      consumedAt: quote.consumedAt ? quote.consumedAt.toISOString() : null,
      isExpired,
      isConsumed,
      vendorGroups,
      items,
    };
  }

  private async getProduct(productId: string): Promise<CheckoutProduct> {
    const product = await this.prisma.product.findUnique({ where: { id: productId }, include: PRODUCT_INCLUDE });
    if (!product) throw new AppException(ErrorCode.PRODUCT_NOT_FOUND, 'Không tìm thấy sản phẩm', HttpStatus.NOT_FOUND);
    return product;
  }

  /** Kiểm tra hiển thị, danh mục, tư cách bán của Vendor, MOQ và đơn vị bán. */
  private async assertSellable(p: CheckoutProduct, requestedQtyDec: Prisma.Decimal) {
    const rev = p.publishedRevision;

    if (p.visibility !== ProductVisibility.ACTIVE || !rev) {
      throw new AppException(
        ErrorCode.PRODUCT_NOT_AVAILABLE,
        `Sản phẩm "${rev?.name || p.sku}" hiện không khả dụng để thanh toán`,
        HttpStatus.CONFLICT,
      );
    }

    if (!rev.category.isActive) {
      throw new AppException(
        ErrorCode.PRODUCT_NOT_AVAILABLE,
        `Danh mục của sản phẩm "${rev.name}" đã ngừng hoạt động`,
        HttpStatus.CONFLICT,
      );
    }

    // Kiểm tra tư cách bán của Vendor
    const elig = await this.eligibility.getEligibility(p.vendor.userId);
    if (!elig.eligible) {
      throw new AppException(
        ErrorCode.VENDOR_NOT_ELIGIBLE,
        `Nhà cung cấp "${p.vendor.displayName || 'Nhà cung cấp'}" hiện không đủ điều kiện bán hàng`,
        HttpStatus.FORBIDDEN,
      );
    }

    // Kiểm tra đơn vị bán và MOQ bằng Decimal
    const moqDec = new Prisma.Decimal(rev.minimumOrderQuantity);
    if (requestedQtyDec.lt(moqDec)) {
      throw new AppException(
        ErrorCode.MINIMUM_ORDER_QUANTITY_NOT_MET,
        `Sản phẩm "${rev.name}" yêu cầu số lượng đặt hàng tối thiểu là ${moqDec.toString()} ${rev.saleUnit}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!this.validateQuantityPrecision(rev.saleUnit, requestedQtyDec)) {
      throw new AppException(
        ErrorCode.INVALID_QUANTITY,
        `Đơn vị ${rev.saleUnit} của sản phẩm "${rev.name}" yêu cầu số lượng hợp lệ`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return rev;
  }

  /** Kiểm tra lại sản phẩm, phân loại IN_STOCK / PREORDER và tính thành tiền theo giá hiện tại. */
  private async prepareItem(
    p: CheckoutProduct,
    quantity: number | Prisma.Decimal,
    cartItem?: { id: string; updatedAt: Date },
  ): Promise<PreparedItem> {
    const requestedQtyDec = new Prisma.Decimal(quantity);
    const rev = await this.assertSellable(p, requestedQtyDec);

    // Phân loại tồn kho khả dụng bằng Decimal (tránh lỗi làm tròn số thực)
    const onHandDec = p.inventory?.onHandQuantity ? new Prisma.Decimal(p.inventory.onHandQuantity) : new Prisma.Decimal(0);
    const reservedDec = p.inventory?.reservedQuantity ? new Prisma.Decimal(p.inventory.reservedQuantity) : new Prisma.Decimal(0);
    const availableStockDec = Prisma.Decimal.max(new Prisma.Decimal(0), onHandDec.sub(reservedDec));

    let classification: CheckoutType;
    if (availableStockDec.gte(requestedQtyDec)) {
      classification = CheckoutType.IN_STOCK;
    } else if (p.preorderEnabled) {
      classification = CheckoutType.PREORDER;
    } else {
      throw new AppException(
        ErrorCode.INSUFFICIENT_STOCK,
        `Sản phẩm "${rev.name}" không đủ tồn kho khả dụng và không hỗ trợ đặt hàng trước`,
        HttpStatus.CONFLICT,
      );
    }

    // Tính thành tiền dòng sản phẩm làm tròn HALF_UP
    const unitPriceVnd = unitPriceFor(rev, requestedQtyDec);
    const lineSubtotal = new Prisma.Decimal(unitPriceVnd)
      .times(requestedQtyDec)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();

    return {
      originProvince: rev.warehouse?.province.name ?? rev.originProvince,
      originDistrict: rev.warehouse ? rev.warehouse.district : rev.originDistrict,
      packWeightKg: rev.packWeightKg ? new Prisma.Decimal(rev.packWeightKg).toNumber() : null,
      cartItemId: cartItem?.id ?? null,
      cartItemUpdatedAt: cartItem?.updatedAt ?? null,
      productId: p.id,
      vendorId: p.vendor.id,
      vendorDisplayName: p.vendor.displayName || 'Nhà cung cấp',
      publishedRevisionId: rev.id,
      productNameSnapshot: rev.name,
      saleUnitSnapshot: rev.saleUnit,
      unitPriceVnd,
      quantity: requestedQtyDec.toNumber(),
      minimumOrderQuantitySnapshot: new Prisma.Decimal(rev.minimumOrderQuantity).toNumber(),
      lineSubtotalVnd: lineSubtotal,
      availabilityAtPreview: classification,
    };
  }

  /** Nhóm sản phẩm theo Vendor rồi tính tiền hàng và phí vận chuyển của từng nhóm. */
  private async priceVendorGroups(items: PreparedItem[], deliveryAddress: DeliveryAddressDto): Promise<PricedVendorGroup[]> {
    const vendorMap = new Map<string, PreparedItem[]>();
    for (const item of items) {
      const list = vendorMap.get(item.vendorId) || [];
      list.push(item);
      vendorMap.set(item.vendorId, list);
    }

    return Promise.all(
      [...vendorMap].map(async ([vendorId, vendorItems]) => {
        const merchandiseSubtotalVnd = vendorItems.reduce((acc, cur) => acc + cur.lineSubtotalVnd, 0);
        const shippingFeeVnd = await this.shippingProvider.calculateShippingFee({
          vendorId,
          items: vendorItems.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
            unit: i.saleUnitSnapshot,
            packWeightKg: i.packWeightKg,
            originProvince: i.originProvince,
            originDistrict: i.originDistrict,
          })),
          deliveryAddress: {
            province: deliveryAddress.province,
            district: deliveryAddress.district,
            ward: deliveryAddress.ward,
            addressLine: deliveryAddress.addressLine,
          },
        });
        return {
          vendorId,
          vendorDisplayName: vendorItems[0]?.vendorDisplayName || 'Nhà cung cấp',
          items: vendorItems,
          merchandiseSubtotalVnd,
          shippingFeeVnd,
          totalVnd: merchandiseSubtotalVnd + shippingFeeVnd,
        };
      }),
    );
  }

  private async createQuoteRecord(
    tx: Prisma.TransactionClient,
    buyerId: string,
    checkoutType: CheckoutType,
    groups: PricedVendorGroup[],
    deliveryAddress: DeliveryAddressDto,
    expiresAt: Date,
    recurringOccurrenceId?: string,
  ): Promise<CheckoutQuoteResponseDto> {
    const quoteMerchandiseSubtotal = groups.reduce((total, group) => total + group.merchandiseSubtotalVnd, 0);
    const quoteShippingFee = groups.reduce((total, group) => total + group.shippingFeeVnd, 0);
    const quoteTotal = quoteMerchandiseSubtotal + quoteShippingFee;

    // Tạo bản ghi CheckoutQuote
    const createdQuote = await tx.checkoutQuote.create({
      data: {
        buyerId,
        checkoutType,
        deliveryAddressSnapshot: deliveryAddress as any,
        merchandiseSubtotalVnd: BigInt(quoteMerchandiseSubtotal),
        shippingFeeVnd: BigInt(quoteShippingFee),
        totalVnd: BigInt(quoteTotal),
        expiresAt,
        ...(recurringOccurrenceId ? { recurringOccurrenceId } : {}),
      },
    });

    const responseVendorGroups: QuoteVendorGroupResponseDto[] = [];
    const responseItems: QuoteItemResponseDto[] = [];

    // Tạo các CheckoutQuoteVendorGroup và CheckoutQuoteItem
    for (const group of groups) {
      const createdGroup = await tx.checkoutQuoteVendorGroup.create({
        data: {
          quoteId: createdQuote.id,
          vendorId: group.vendorId,
          merchandiseSubtotalVnd: BigInt(group.merchandiseSubtotalVnd),
          shippingFeeVnd: BigInt(group.shippingFeeVnd),
          totalVnd: BigInt(group.totalVnd),
        },
      });

      const groupItems: QuoteItemResponseDto[] = [];
      for (const item of group.items) {
        const createdItem = await tx.checkoutQuoteItem.create({
          data: {
            quoteId: createdQuote.id,
            vendorGroupId: createdGroup.id,
            productId: item.productId,
            vendorId: item.vendorId,
            publishedRevisionId: item.publishedRevisionId,
            productNameSnapshot: item.productNameSnapshot,
            saleUnitSnapshot: item.saleUnitSnapshot,
            unitPriceVnd: BigInt(item.unitPriceVnd),
            quantity: new Prisma.Decimal(item.quantity),
            minimumOrderQuantitySnapshot: new Prisma.Decimal(item.minimumOrderQuantitySnapshot),
            lineSubtotalVnd: BigInt(item.lineSubtotalVnd),
            availabilityAtPreview: item.availabilityAtPreview,
            sourceCartItemId: item.cartItemId,
            sourceCartItemUpdatedAt: item.cartItemUpdatedAt ?? null,
          },
        });

        const mapped = this.mapQuoteItem(createdItem);
        groupItems.push(mapped);
        responseItems.push(mapped);
      }

      responseVendorGroups.push({
        id: createdGroup.id,
        vendorId: group.vendorId,
        vendorDisplayName: group.vendorDisplayName,
        merchandiseSubtotalVnd: group.merchandiseSubtotalVnd,
        shippingFeeVnd: group.shippingFeeVnd,
        totalVnd: group.totalVnd,
        items: groupItems,
      });
    }

    return {
      id: createdQuote.id,
      buyerId,
      checkoutType,
      deliveryAddress,
      merchandiseSubtotalVnd: quoteMerchandiseSubtotal,
      shippingFeeVnd: quoteShippingFee,
      totalVnd: quoteTotal,
      expiresAt: expiresAt.toISOString(),
      consumedAt: null,
      isExpired: false,
      isConsumed: false,
      vendorGroups: responseVendorGroups,
      items: responseItems,
    };
  }

  private mapQuoteItem(it: any): QuoteItemResponseDto {
    return {
      id: it.id,
      productId: it.productId,
      vendorId: it.vendorId,
      publishedRevisionId: it.publishedRevisionId,
      productNameSnapshot: it.productNameSnapshot,
      saleUnitSnapshot: it.saleUnitSnapshot,
      unitPriceVnd: Number(it.unitPriceVnd),
      quantity: Number(it.quantity),
      minimumOrderQuantitySnapshot: Number(it.minimumOrderQuantitySnapshot),
      lineSubtotalVnd: Number(it.lineSubtotalVnd),
      availabilityAtPreview: it.availabilityAtPreview,
      sourceCartItemId: it.sourceCartItemId ?? null,
      sourceCartItemUpdatedAt: it.sourceCartItemUpdatedAt ? it.sourceCartItemUpdatedAt.toISOString() : null,
    };
  }

  private validateQuantityPrecision(unit: SaleUnit, quantity: number | Prisma.Decimal): boolean {
    const dec = quantity instanceof Prisma.Decimal ? quantity : new Prisma.Decimal(quantity);
    if (dec.lte(0)) return false;
    if (unit === SaleUnit.KG) {
      return dec.decimalPlaces() <= 3;
    }
    return dec.isInteger();
  }
}
