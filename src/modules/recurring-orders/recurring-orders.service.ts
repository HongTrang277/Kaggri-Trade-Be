import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-code.js';
import { addDays, fromDbDate, toDbDate, vietnamToday } from '../../common/utils/vietnam-date.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { RecurringOccurrenceStatus, RecurringOrderStatus } from '../../generated/prisma/enums.js';
import type { DeliveryAddressDto } from '../cart/dto/checkout.dto.js';
import { CheckoutService } from '../cart/services/checkout.service.js';
import { unitPriceFor } from '../products/price-tiers.js';
import type { CreateRecurringOrderDto, RecurringOrderListResponseDto, RecurringOrderResponseDto } from './dto/recurring-order.dto.js';
import { nextDeliveryDate } from './recurring-schedule.js';

/** Mỗi kỳ được mở cho Buyer xác nhận trước ngày giao từng này ngày. */
export const OCCURRENCE_LEAD_DAYS = 2;
const MAX_SCHEDULE_DAYS = 366;

const { PENDING_VENDOR, ACTIVE, PAUSED, REJECTED, CANCELLED, COMPLETED } = RecurringOrderStatus;
const { AWAITING_BUYER, SKIPPED, EXPIRED } = RecurringOccurrenceStatus;

const DETAIL_INCLUDE = {
  vendor: { select: { displayName: true } },
  product: { select: { publishedRevision: { select: { unitPriceVnd: true, priceTiers: true } } } },
  occurrences: {
    orderBy: { deliveryDate: 'desc' },
    take: 10,
    include: { parentOrder: { select: { orderNumber: true, status: true, vendorOrders: { select: { orderNumber: true } } } } },
  },
} satisfies Prisma.RecurringOrderInclude;

type RecurringOrderDetail = Prisma.RecurringOrderGetPayload<{ include: typeof DETAIL_INCLUDE }>;

const scheduleOf = (row: { weekdays: number[]; intervalWeeks: number; startDate: Date; endDate: Date }) => ({
  weekdays: row.weekdays,
  intervalWeeks: row.intervalWeeks,
  startDate: fromDbDate(row.startDate),
  endDate: fromDbDate(row.endDate),
});

@Injectable()
export class RecurringOrdersService {
  private readonly logger = new Logger(RecurringOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: CheckoutService,
  ) {}

  // ---------------------------------------------------------------- Buyer

  async create(buyerId: string, dto: CreateRecurringOrderDto): Promise<RecurringOrderResponseDto> {
    if (dto.startDate <= vietnamToday()) throw this.invalid('Ngày bắt đầu phải từ ngày mai trở đi');
    if (dto.endDate < dto.startDate) throw this.invalid('Ngày kết thúc phải sau ngày bắt đầu');
    if (dto.endDate > addDays(dto.startDate, MAX_SCHEDULE_DAYS)) throw this.invalid('Lịch định kỳ kéo dài tối đa 1 năm');
    const weekdays = [...dto.weekdays].sort((a, b) => a - b);
    if (!nextDeliveryDate({ ...dto, weekdays }, dto.startDate)) {
      throw this.invalid('Không có ngày giao nào trong khoảng thời gian đã chọn');
    }

    const { product, revision } = await this.checkout.assertOrderable(dto.productId, dto.quantity);
    const created = await this.prisma.recurringOrder.create({
      data: {
        buyerId,
        vendorId: product.vendorId,
        productId: product.id,
        productNameSnapshot: revision.name,
        saleUnitSnapshot: revision.saleUnit,
        referenceUnitPriceVnd: unitPriceFor(revision, dto.quantity),
        quantity: new Prisma.Decimal(dto.quantity),
        weekdays,
        intervalWeeks: dto.intervalWeeks,
        startDate: toDbDate(dto.startDate),
        endDate: toDbDate(dto.endDate),
        deliveryAddressSnapshot: { ...dto.deliveryAddress },
      },
    });
    return this.getForBuyer(created.id);
  }

  async listForBuyer(buyerId: string): Promise<RecurringOrderListResponseDto> {
    const rows = await this.prisma.recurringOrder.findMany({
      where: { buyerId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: DETAIL_INCLUDE,
    });
    return { items: await Promise.all(rows.map((row) => this.mapForBuyer(row))) };
  }

  async pause(buyerId: string, id: string): Promise<RecurringOrderResponseDto> {
    await this.transition({ id, buyerId, status: ACTIVE }, { status: PAUSED, nextDeliveryDate: null });
    return this.getForBuyer(id);
  }

  async resume(buyerId: string, id: string): Promise<RecurringOrderResponseDto> {
    await this.activate({ id, buyerId, status: PAUSED });
    return this.getForBuyer(id);
  }

  /** Hủy lịch và bỏ qua các kỳ chưa đặt; đơn hàng đã sinh vẫn xử lý theo luồng đơn thông thường. */
  async cancel(buyerId: string, id: string): Promise<RecurringOrderResponseDto> {
    await this.prisma.$transaction(async (tx) => {
      await this.transition({ id, buyerId, status: { in: [PENDING_VENDOR, ACTIVE, PAUSED] } }, { status: CANCELLED, nextDeliveryDate: null }, tx);
      await tx.recurringOrderOccurrence.updateMany({
        where: { recurringOrderId: id, status: AWAITING_BUYER },
        data: { status: SKIPPED },
      });
    });
    return this.getForBuyer(id);
  }

  async skipOccurrence(buyerId: string, occurrenceId: string): Promise<RecurringOrderResponseDto> {
    const occurrence = await this.findOccurrence(buyerId, occurrenceId);
    const { count } = await this.prisma.recurringOrderOccurrence.updateMany({
      where: { id: occurrenceId, status: AWAITING_BUYER },
      data: { status: SKIPPED },
    });
    if (count !== 1) throw this.conflict('Kỳ giao này không còn chờ xác nhận');
    return this.getForBuyer(occurrence.recurringOrderId);
  }

  /** Tạo báo giá theo giá, tồn kho và phí giao hiện tại; Buyer chọn cách thanh toán tại trang checkout. */
  async quoteOccurrence(buyerId: string, occurrenceId: string) {
    const occurrence = await this.findOccurrence(buyerId, occurrenceId);
    const deliveryDate = fromDbDate(occurrence.deliveryDate);
    if (occurrence.status !== AWAITING_BUYER || deliveryDate <= vietnamToday()) {
      throw this.conflict('Kỳ giao này không còn chờ xác nhận');
    }
    const schedule = occurrence.recurringOrder;
    const address = schedule.deliveryAddressSnapshot as unknown as DeliveryAddressDto;
    const note = `Đơn định kỳ, giao ngày ${deliveryDate.split('-').reverse().join('/')}`;
    try {
      const quote = await this.checkout.createRecurringQuote(buyerId, {
        occurrenceId,
        productId: schedule.productId,
        quantity: schedule.quantity,
        deliveryAddress: { ...address, deliveryNote: [note, address.deliveryNote].filter(Boolean).join('. ') },
      });
      return quote;
    } catch (error) {
      if (error instanceof AppException) {
        throw error;
      }
      throw this.conflict('Không thể kiểm tra giá hoặc tồn kho cho kỳ giao này. Vui lòng thử lại.');
    }
  }

  // --------------------------------------------------------------- Vendor

  async listForVendor(vendorUserId: string): Promise<RecurringOrderListResponseDto> {
    const rows = await this.prisma.recurringOrder.findMany({
      where: { vendor: { userId: vendorUserId } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: DETAIL_INCLUDE,
    });
    return { items: rows.map((row) => this.mapForVendor(row)) };
  }

  async accept(vendorUserId: string, id: string): Promise<RecurringOrderResponseDto> {
    await this.activate({ id, vendor: { userId: vendorUserId }, status: PENDING_VENDOR }, { respondedAt: new Date() });
    return this.mapForVendor(await this.get(id));
  }

  async reject(vendorUserId: string, id: string, reason: string): Promise<RecurringOrderResponseDto> {
    await this.transition(
      { id, vendor: { userId: vendorUserId }, status: PENDING_VENDOR },
      { status: REJECTED, rejectionReason: reason.trim(), respondedAt: new Date() },
    );
    return this.mapForVendor(await this.get(id));
  }

  // ------------------------------------------------------------- Tác vụ nền

  /** Đóng các kỳ quá hạn xác nhận và mở các kỳ sắp đến ngày giao. */
  async processDue(now: Date = new Date()): Promise<{ opened: number; expired: number }> {
    const today = vietnamToday(now);
    const expired = await this.prisma.recurringOrderOccurrence.updateMany({
      where: { status: AWAITING_BUYER, deliveryDate: { lte: toDbDate(today) } },
      data: { status: EXPIRED },
    });
    const due = await this.prisma.recurringOrder.findMany({
      where: { status: ACTIVE, nextDeliveryDate: { lte: toDbDate(addDays(today, OCCURRENCE_LEAD_DAYS)) } },
      select: { id: true },
    });
    let opened = 0;
    for (const { id } of due) {
      try {
        opened += await this.openDueOccurrences(id, now);
      } catch (error) {
        this.logger.error(`Lỗi mở kỳ giao cho lịch ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { opened, expired: expired.count };
  }

  private openDueOccurrences(id: string, now: Date): Promise<number> {
    const today = vietnamToday(now);
    const horizon = addDays(today, OCCURRENCE_LEAD_DAYS);
    return this.prisma.$transaction(async (tx) => {
      // Khóa lịch để hai tiến trình quét, hoặc quét và tạm dừng/hủy, không chạy chồng nhau.
      await tx.$executeRaw`SELECT "id" FROM "recurring_orders" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const row = await tx.recurringOrder.findUnique({ where: { id } });
      if (!row || row.status !== ACTIVE || !row.nextDeliveryDate) return 0;

      const schedule = scheduleOf(row);
      // Ngày đã trôi qua khi máy chủ ngừng hoạt động thì bỏ qua, không tạo kỳ bù.
      const tomorrow = addDays(today, 1);
      const stored = fromDbDate(row.nextDeliveryDate);
      let next = nextDeliveryDate(schedule, stored > tomorrow ? stored : tomorrow);
      const dates: string[] = [];
      while (next && next <= horizon) {
        dates.push(next);
        next = nextDeliveryDate(schedule, addDays(next, 1));
      }
      const { count } = await tx.recurringOrderOccurrence.createMany({
        data: dates.map((date) => ({ recurringOrderId: id, deliveryDate: toDbDate(date) })),
        skipDuplicates: true,
      });
      await tx.recurringOrder.update({
        where: { id },
        data: next ? { nextDeliveryDate: toDbDate(next) } : { nextDeliveryDate: null, status: COMPLETED },
      });
      return count;
    });
  }

  // -------------------------------------------------------------- Nội bộ

  /** Bật lịch từ ngày giao kế tiếp và mở ngay kỳ sắp tới nếu đã đến hạn. */
  private async activate(where: Prisma.RecurringOrderWhereInput & { id: string }, data: Prisma.RecurringOrderUpdateManyMutationInput = {}): Promise<void> {
    const now = new Date();
    const row = await this.prisma.recurringOrder.findFirst({ where });
    if (!row) return this.failTransition(where);
    const next = nextDeliveryDate(scheduleOf(row), addDays(vietnamToday(now), 1));
    if (!next) throw this.conflict('Lịch định kỳ đã hết thời hạn, vui lòng tạo lịch mới');
    await this.transition(where, { ...data, status: ACTIVE, nextDeliveryDate: toDbDate(next) });
    await this.openDueOccurrences(row.id, now);
  }

  private async transition(
    where: Prisma.RecurringOrderWhereInput & { id: string },
    data: Prisma.RecurringOrderUpdateManyMutationInput,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const { count } = await client.recurringOrder.updateMany({ where, data });
    if (count !== 1) await this.failTransition(where);
  }

  /** Phân biệt lịch không thuộc người dùng (404) với lịch sai trạng thái (409). */
  private async failTransition(where: Prisma.RecurringOrderWhereInput): Promise<never> {
    const ownership = { ...where };
    delete ownership.status;
    const owned = await this.prisma.recurringOrder.count({ where: ownership });
    if (!owned) throw this.notFound('Không tìm thấy lịch định kỳ');
    throw this.conflict('Trạng thái lịch định kỳ đã thay đổi, vui lòng tải lại');
  }

  private async findOccurrence(buyerId: string, id: string) {
    const occurrence = await this.prisma.recurringOrderOccurrence.findFirst({
      where: { id, recurringOrder: { buyerId } },
      include: { recurringOrder: true },
    });
    if (!occurrence) throw this.notFound('Không tìm thấy kỳ giao định kỳ');
    return occurrence;
  }

  private get(id: string): Promise<RecurringOrderDetail> {
    return this.prisma.recurringOrder.findUniqueOrThrow({ where: { id }, include: DETAIL_INCLUDE });
  }

  private async getForBuyer(id: string): Promise<RecurringOrderResponseDto> {
    return this.mapForBuyer(await this.get(id));
  }

  private async mapForBuyer(row: RecurringOrderDetail): Promise<RecurringOrderResponseDto> {
    let issue: string | null = null;
    if (row.occurrences.some((item) => item.status === AWAITING_BUYER)) {
      try {
        await this.checkout.checkProduct(row.productId, row.quantity);
      } catch (error) {
        if (!(error instanceof AppException)) throw error;
        issue = error.message;
      }
    }
    return { ...this.map(row), deliveryAddress: row.deliveryAddressSnapshot as unknown as DeliveryAddressDto, issue };
  }

  /** Vendor chỉ thấy tỉnh giao, và mã đơn là mã đơn bán (mỗi kỳ chỉ có một Vendor). */
  private mapForVendor(row: RecurringOrderDetail): RecurringOrderResponseDto {
    const data = this.map(row);
    data.occurrences.forEach((item, index) => {
      item.orderNumber = row.occurrences[index]?.parentOrder?.vendorOrders[0]?.orderNumber ?? null;
    });
    return data;
  }

  private map(row: RecurringOrderDetail): RecurringOrderResponseDto {
    return {
      id: row.id,
      productId: row.productId,
      productName: row.productNameSnapshot,
      saleUnit: row.saleUnitSnapshot,
      vendorDisplayName: row.vendor.displayName || 'Nhà cung cấp',
      quantity: Number(row.quantity),
      referenceUnitPriceVnd: row.referenceUnitPriceVnd,
      currentUnitPriceVnd: row.product.publishedRevision && unitPriceFor(row.product.publishedRevision, row.quantity),
      ...scheduleOf(row),
      nextDeliveryDate: row.nextDeliveryDate ? fromDbDate(row.nextDeliveryDate) : null,
      status: row.status,
      rejectionReason: row.rejectionReason,
      deliveryProvince: (row.deliveryAddressSnapshot as unknown as DeliveryAddressDto).province,
      createdAt: row.createdAt.toISOString(),
      occurrences: row.occurrences.map((item) => ({
        id: item.id,
        deliveryDate: fromDbDate(item.deliveryDate),
        status: item.status,
        orderNumber: item.parentOrder?.orderNumber ?? null,
        orderStatus: item.parentOrder?.status ?? null,
      })),
    };
  }

  private invalid(message: string) {
    return new AppException(ErrorCode.VALIDATION_ERROR, message, HttpStatus.BAD_REQUEST);
  }

  private conflict(message: string) {
    return new AppException(ErrorCode.CONFLICT, message, HttpStatus.CONFLICT);
  }

  private notFound(message: string) {
    return new AppException(ErrorCode.RESOURCE_NOT_FOUND, message, HttpStatus.NOT_FOUND);
  }
}
