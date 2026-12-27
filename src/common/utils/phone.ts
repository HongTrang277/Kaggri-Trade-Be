import { Transform } from 'class-transformer';

/** Phone numbers are stored in E.164 form, e.g. +84918892233. */
export const E164_PHONE = /^\+?[1-9]\d{7,14}$/;

/**
 * Turns how people in Vietnam usually write a number (0918 892 233, 0918.892.233) into E.164 (+84918892233).
 * Anything else is only stripped of spaces, dots, dashes and brackets, and left for validation to judge.
 */
export function normalizePhone(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const compact = value.trim().replace(/[\s.\-()]/g, '');
  if (/^0\d{9,10}$/.test(compact)) return `+84${compact.slice(1)}`;
  return compact;
}

export const NormalizePhone = (): PropertyDecorator => Transform(({ value }): unknown => normalizePhone(value));
