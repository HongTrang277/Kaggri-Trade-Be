import { describe, expect, it } from 'vitest';
import { addDays, isoWeekday, vietnamToday, weeksBetween } from '../../common/utils/vietnam-date.js';
import { nextDeliveryDate } from './recurring-schedule.js';

describe('ngày theo lịch Việt Nam', () => {
  it('đổi ngày lúc 0 giờ Việt Nam, không phải 0 giờ UTC', () => {
    expect(vietnamToday(new Date('2026-12-27T16:59:59Z'))).toBe('2026-12-27');
    expect(vietnamToday(new Date('2026-12-27T17:00:00Z'))).toBe('2026-12-28');
  });

  it('tính thứ, cộng ngày và số tuần qua mốc cuối năm', () => {
    expect(isoWeekday('2026-12-28')).toBe(1);
    expect(isoWeekday('2027-01-03')).toBe(7);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(weeksBetween('2026-12-30', '2027-01-03')).toBe(0);
    expect(weeksBetween('2026-12-30', '2027-01-04')).toBe(1);
  });
});

describe('nextDeliveryDate', () => {
  // 2026-12-28 là Thứ Hai.
  const weekly = { weekdays: [1, 4], intervalWeeks: 1, startDate: '2026-12-28', endDate: '2027-01-10' };

  it('lấy ngày giao gần nhất kể từ mốc, tính cả chính ngày đó', () => {
    expect(nextDeliveryDate(weekly, '2026-12-01')).toBe('2026-12-28');
    expect(nextDeliveryDate(weekly, '2026-12-28')).toBe('2026-12-28');
    expect(nextDeliveryDate(weekly, '2026-12-29')).toBe('2026-12-31');
    expect(nextDeliveryDate(weekly, '2027-01-01')).toBe('2027-01-04');
  });

  it('trả null khi hết lịch', () => {
    expect(nextDeliveryDate(weekly, '2027-01-08')).toBeNull();
    expect(nextDeliveryDate({ ...weekly, startDate: '2026-12-29', endDate: '2026-12-30' }, '2026-12-29')).toBeNull();
  });

  it('lịch hai tuần một lần bám theo tuần của ngày bắt đầu', () => {
    const biweekly = { weekdays: [1], intervalWeeks: 2, startDate: '2026-12-30', endDate: '2027-03-01' };
    // Tuần bắt đầu (28/12) không còn Thứ Hai nào sau 30/12, nên kỳ đầu là hai tuần sau đó.
    expect(nextDeliveryDate(biweekly, '2026-12-30')).toBe('2027-01-11');
    expect(nextDeliveryDate(biweekly, '2027-01-12')).toBe('2027-01-25');
  });
});
