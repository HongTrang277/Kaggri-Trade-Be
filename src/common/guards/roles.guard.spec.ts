import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { UserRole } from '../../generated/prisma/enums.js';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { RolesGuard } from './roles.guard.js';

const contextFor = (role: UserRole): ExecutionContext => {
  const handler = (): void => undefined;
  Reflect.defineMetadata(ROLES_KEY, [UserRole.ADMIN], handler);
  return {
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as unknown as ExecutionContext;
};

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  it('allows an Admin through an Admin-only guard', () => {
    expect(guard.canActivate(contextFor(UserRole.ADMIN))).toBe(true);
  });

  it('denies a Buyer from an Admin-only guard', () => {
    expect(guard.canActivate(contextFor(UserRole.BUYER))).toBe(false);
  });
});
