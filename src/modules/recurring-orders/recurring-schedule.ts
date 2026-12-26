import { addDays, isoWeekday, weeksBetween } from '../../common/utils/vietnam-date.js';

export interface DeliverySchedule {
  weekdays: number[];
  intervalWeeks: number;
  startDate: string;
  endDate: string;
}

/** Ngày giao đầu tiên của lịch kể từ `from` (tính cả ngày đó), hoặc null nếu lịch đã hết. */
export function nextDeliveryDate(schedule: DeliverySchedule, from: string): string | null {
  let date = from > schedule.startDate ? from : schedule.startDate;
  // Một chu kỳ đầy đủ cộng một tuần luôn chứa ngày giao kế tiếp nếu lịch còn hiệu lực.
  for (let i = 0; i < 7 * (schedule.intervalWeeks + 1) && date <= schedule.endDate; i++) {
    if (schedule.weekdays.includes(isoWeekday(date)) && weeksBetween(schedule.startDate, date) % schedule.intervalWeeks === 0) {
      return date;
    }
    date = addDays(date, 1);
  }
  return null;
}
