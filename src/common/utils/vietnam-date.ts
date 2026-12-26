/** Ngày theo lịch Việt Nam (UTC+7), biểu diễn dạng YYYY-MM-DD để tránh lệch múi giờ máy chủ. */
const DAY_MS = 86_400_000;
const VIETNAM_OFFSET_MS = 7 * 3_600_000;

export const toDbDate = (date: string): Date => new Date(`${date}T00:00:00.000Z`);

export const fromDbDate = (date: Date): string => date.toISOString().slice(0, 10);

export const vietnamToday = (now: Date = new Date()): string => fromDbDate(new Date(now.getTime() + VIETNAM_OFFSET_MS));

export const addDays = (date: string, days: number): string => fromDbDate(new Date(toDbDate(date).getTime() + days * DAY_MS));

/** Thứ theo ISO: 1 = Thứ Hai ... 7 = Chủ nhật. */
export const isoWeekday = (date: string): number => toDbDate(date).getUTCDay() || 7;

/** Số tuần (bắt đầu Thứ Hai) giữa hai ngày. */
export const weeksBetween = (from: string, to: string): number => {
  const monday = (date: string) => toDbDate(date).getTime() - (isoWeekday(date) - 1) * DAY_MS;
  return Math.round((monday(to) - monday(from)) / (7 * DAY_MS));
};
