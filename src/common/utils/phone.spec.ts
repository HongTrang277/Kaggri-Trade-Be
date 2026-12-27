import { describe, expect, it } from 'vitest';
import { E164_PHONE, normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it.each([
    ['0918892233', '+84918892233'],
    ['0918 892 233', '+84918892233'],
    ['0918.892.233', '+84918892233'],
    ['(028) 3822-1234', '+842838221234'],
    ['+84918892233', '+84918892233'],
    ['84918892233', '84918892233'],
  ])('turns %s into %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
    expect(E164_PHONE.test(expected)).toBe(true);
  });

  it('leaves values that are not numbers for validation to reject', () => {
    expect(E164_PHONE.test(normalizePhone('012') as string)).toBe(false);
    expect(E164_PHONE.test(normalizePhone('abc') as string)).toBe(false);
    expect(normalizePhone(undefined)).toBeUndefined();
  });
});
