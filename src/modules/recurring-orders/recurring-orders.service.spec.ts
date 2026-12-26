import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../generated/prisma/client.js';
import { RecurringOccurrenceStatus, RecurringOrderStatus, SaleUnit } from '../../generated/prisma/enums.js';
import { AppException } from '../../common/errors/app.exception.js';
import { toDbDate } from '../../common/utils/vietnam-date.js';
import { RecurringOrdersService } from './recurring-orders.service.js';

const deliveryAddress = {
  recipientName: 'Nguyễn Văn A',
  recipientPhone: '0901234567',
  province: 'Đà Nẵng',
  ward: 'Hòa Cường',
  addressLine: '123 Đường 2/9',
};

// Thứ Bảy 26/12/2026, 10 giờ sáng giờ Việt Nam; kỳ mở trước 2 ngày nên hạn mở là Thứ Hai 28/12.
const NOW = new Date('2026-12-26T03:00:00Z');

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'ro-1',
  buyerId: 'b-1',
  vendorId: 'v-1',
  productId: 'p-1',
  productNameSnapshot: 'Xà lách',
  saleUnitSnapshot: SaleUnit.KG,
  referenceUnitPriceVnd: 25000,
  quantity: new Prisma.Decimal(10),
  weekdays: [1, 4],
  intervalWeeks: 1,
  startDate: toDbDate('2026-12-28'),
  endDate: toDbDate('2027-01-31'),
  nextDeliveryDate: toDbDate('2026-12-28'),
  deliveryAddressSnapshot: deliveryAddress,
  status: RecurringOrderStatus.ACTIVE,
  respondedAt: null,
  rejectionReason: null,
  createdAt: NOW,
  updatedAt: NOW,
  vendor: { displayName: 'Nông trại A' },
  product: { publishedRevision: { unitPriceVnd: 27000 } },
  occurrences: [],
  ...overrides,
});

describe('RecurringOrdersService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const makeService = (current: any = row()) => {
    const prisma: any = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $transaction: vi.fn((cb: any) => cb(prisma)),
      recurringOrder: {
        create: vi.fn().mockResolvedValue({ id: 'ro-1' }),
        findUnique: vi.fn().mockResolvedValue(current),
        findUniqueOrThrow: vi.fn().mockResolvedValue(current),
        findFirst: vi.fn().mockResolvedValue(current),
        findMany: vi.fn().mockResolvedValue([current]),
        count: vi.fn().mockResolvedValue(1),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      recurringOrderOccurrence: {
        createMany: vi.fn().mockImplementation(({ data }: any) => ({ count: data.length })),
        findFirst: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const checkout: any = {
      assertOrderable: vi.fn().mockResolvedValue({
        product: { id: 'p-1', vendorId: 'v-1' },
        revision: { name: 'Xà lách', saleUnit: SaleUnit.KG, unitPriceVnd: 25000 },
      }),
      checkProduct: vi.fn().mockResolvedValue(undefined),
      createRecurringQuote: vi.fn().mockResolvedValue({ id: 'quote-1' }),
    };
    return { service: new RecurringOrdersService(prisma, checkout), prisma, checkout };
  };

  const dto = {
    productId: 'p-1',
    quantity: 10,
    weekdays: [4, 1],
    intervalWeeks: 1,
    startDate: '2026-12-28',
    endDate: '2027-01-31',
    deliveryAddress,
  };

  describe('create', () => {
    it('lưu giá tham chiếu và chờ Vendor xác nhận, chưa mở kỳ nào', async () => {
      const { service, prisma } = makeService();
      await service.create('b-1', dto);
      const { data } = prisma.recurringOrder.create.mock.calls[0][0];
      expect(data).toMatchObject({ buyerId: 'b-1', vendorId: 'v-1', referenceUnitPriceVnd: 25000, weekdays: [1, 4] });
      expect(data.status).toBeUndefined();
      expect(prisma.recurringOrderOccurrence.createMany).not.toHaveBeenCalled();
    });

    it.each([
      ['bắt đầu hôm nay', { startDate: '2026-12-26' }],
      ['kết thúc trước khi bắt đầu', { endDate: '2026-12-27' }],
      ['kéo dài hơn một năm', { endDate: '2028-01-01' }],
      ['không có ngày giao nào trong khoảng', { weekdays: [3], endDate: '2026-12-29' }],
    ])('từ chối lịch %s', async (_name, override) => {
      const { service, prisma } = makeService();
      await expect(service.create('b-1', { ...dto, ...override })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(prisma.recurringOrder.create).not.toHaveBeenCalled();
    });
  });

  describe('processDue', () => {
    it('mở kỳ trong hạn 2 ngày và chuyển sang ngày giao kế tiếp', async () => {
      const { service, prisma } = makeService();
      await expect(service.processDue(NOW)).resolves.toEqual({ opened: 1, expired: 0 });
      expect(prisma.recurringOrderOccurrence.createMany).toHaveBeenCalledWith({
        data: [{ recurringOrderId: 'ro-1', deliveryDate: toDbDate('2026-12-28') }],
        skipDuplicates: true,
      });
      expect(prisma.recurringOrder.update).toHaveBeenCalledWith({
        where: { id: 'ro-1' },
        data: { nextDeliveryDate: toDbDate('2026-12-31') },
      });
    });

    it('bỏ qua các ngày đã trôi qua khi máy chủ ngừng hoạt động', async () => {
      const { service, prisma } = makeService();
      await service.processDue(new Date('2027-01-12T03:00:00Z'));
      expect(prisma.recurringOrderOccurrence.createMany.mock.calls[0][0].data).toEqual([
        { recurringOrderId: 'ro-1', deliveryDate: toDbDate('2027-01-14') },
      ]);
    });

    it('hoàn tất lịch sau kỳ cuối cùng', async () => {
      const { service, prisma } = makeService(row({ endDate: toDbDate('2026-12-29') }));
      await service.processDue(NOW);
      expect(prisma.recurringOrder.update).toHaveBeenCalledWith({
        where: { id: 'ro-1' },
        data: { nextDeliveryDate: null, status: RecurringOrderStatus.COMPLETED },
      });
    });

    it('không mở kỳ nếu lịch vừa bị tạm dừng trước khi lấy được khóa', async () => {
      const { service, prisma } = makeService(row({ status: RecurringOrderStatus.PAUSED }));
      await expect(service.processDue(NOW)).resolves.toMatchObject({ opened: 0 });
      expect(prisma.recurringOrderOccurrence.createMany).not.toHaveBeenCalled();
    });

    it('một lịch lỗi không chặn các lịch còn lại', async () => {
      const { service, prisma } = makeService();
      vi.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
      prisma.recurringOrder.findMany.mockResolvedValue([{ id: 'bad' }, { id: 'ro-1' }]);
      prisma.$transaction.mockRejectedValueOnce(new Error('mất kết nối'));
      await expect(service.processDue(NOW)).resolves.toMatchObject({ opened: 1 });
    });
  });

  it('Vendor chấp nhận thì kích hoạt lịch và mở ngay kỳ đã đến hạn', async () => {
    const { service, prisma } = makeService();
    await service.accept('vu-1', 'ro-1');
    expect(prisma.recurringOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'ro-1', vendor: { userId: 'vu-1' }, status: RecurringOrderStatus.PENDING_VENDOR },
      data: expect.objectContaining({ status: RecurringOrderStatus.ACTIVE, nextDeliveryDate: toDbDate('2026-12-28') }),
    });
    expect(prisma.recurringOrderOccurrence.createMany).toHaveBeenCalledTimes(1);
  });

  it('phân biệt lịch của người khác (404) và lịch sai trạng thái (409)', async () => {
    const { service, prisma } = makeService();
    prisma.recurringOrder.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.pause('b-1', 'ro-1')).rejects.toMatchObject({ code: 'CONFLICT' });
    prisma.recurringOrder.count.mockResolvedValue(0);
    await expect(service.pause('b-2', 'ro-1')).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(prisma.recurringOrder.count).toHaveBeenLastCalledWith({ where: { id: 'ro-1', buyerId: 'b-2' } });
  });

  it('hủy lịch thì bỏ qua các kỳ đang chờ', async () => {
    const { service, prisma } = makeService();
    await service.cancel('b-1', 'ro-1');
    expect(prisma.recurringOrderOccurrence.updateMany).toHaveBeenCalledWith({
      where: { recurringOrderId: 'ro-1', status: RecurringOccurrenceStatus.AWAITING_BUYER },
      data: { status: RecurringOccurrenceStatus.SKIPPED },
    });
  });

  it('báo giá kỳ giao ghi rõ ngày giao và giữ ghi chú của Buyer', async () => {
    const { service, prisma, checkout } = makeService();
    const occurrence = {
      id: 'occ-1',
      deliveryDate: toDbDate('2026-12-28'),
      status: RecurringOccurrenceStatus.AWAITING_BUYER,
      recurringOrder: row({ deliveryAddressSnapshot: { ...deliveryAddress, deliveryNote: 'Gọi trước' } }),
    };
    prisma.recurringOrderOccurrence.findFirst.mockResolvedValue(occurrence);
    await service.quoteOccurrence('b-1', 'occ-1');
    expect(checkout.createRecurringQuote.mock.calls[0][1]).toMatchObject({
      occurrenceId: 'occ-1',
      deliveryAddress: { deliveryNote: 'Đơn định kỳ, giao ngày 28/12/2026. Gọi trước' },
    });

    prisma.recurringOrderOccurrence.findFirst.mockResolvedValue({ ...occurrence, deliveryDate: toDbDate('2026-12-26') });
    await expect(service.quoteOccurrence('b-1', 'occ-1')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('Buyer thấy lý do chưa đặt được; Vendor không thấy thông tin người nhận', async () => {
    const occurrences = [{ id: 'occ-1', deliveryDate: toDbDate('2026-12-28'), status: RecurringOccurrenceStatus.AWAITING_BUYER, parentOrder: null }];
    const { service, checkout } = makeService(row({ occurrences }));
    checkout.checkProduct.mockRejectedValue(new AppException('INSUFFICIENT_STOCK', 'Không đủ tồn kho', 409));

    const buyer = (await service.listForBuyer('b-1')).items[0]!;
    expect(buyer).toMatchObject({ issue: 'Không đủ tồn kho', currentUnitPriceVnd: 27000, deliveryAddress });

    const vendor = (await service.listForVendor('vu-1')).items[0]!;
    expect(vendor.deliveryProvince).toBe('Đà Nẵng');
    expect(JSON.stringify(vendor)).not.toMatch(/Nguyễn Văn A|0901234567|123 Đường/);
  });
});
