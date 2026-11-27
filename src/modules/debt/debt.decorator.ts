import { applyDecorators, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import type { RequestWithId } from '../../common/middleware/request-id.middleware.js';
import { ApiErrorResponse } from '../../common/swagger/api-response.decorators.js';
import { OrderActorType, UserRole } from '../../generated/prisma/enums.js';

export const RequestId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<RequestWithId>().requestId,
);

export function DebtApiErrors(): ClassDecorator & MethodDecorator {
  return applyDecorators(
    ApiErrorResponse(400, 'Dữ liệu đầu vào không hợp lệ hoặc thiếu Idempotency-Key'),
    ApiErrorResponse(401, 'Cần đăng nhập'),
    ApiErrorResponse(403, 'Không có quyền truy cập dữ liệu công nợ này'),
    ApiErrorResponse(404, 'Không tìm thấy khoản nợ, bảng kê, lệnh chi hoặc yêu cầu'),
    ApiErrorResponse(
      409,
      'Xung đột nghiệp vụ: STALE_VERSION, SNAPSHOT_CHANGED, IDEMPOTENCY_KEY_CONFLICT, INSUFFICIENT_COLLECTABLE, INVALID_TRANSITION, SETTLEMENT_HOLD_CHANGED, SETTLEMENT_ALREADY_FINALIZED, PAYOUT_IN_PROGRESS, LEDGER_MISMATCH',
    ),
  );
}

export const ApiDebtIdempotencyKey = (description: string): MethodDecorator =>
  ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description,
    example: '550e8400-e29b-41d4-a716-446655440000',
  });

export interface DebtActor {
  type: OrderActorType;
  userId: string | null;
  requestId?: string;
}

export const SYSTEM_DEBT_ACTOR: DebtActor = {
  type: OrderActorType.SYSTEM,
  userId: null,
};

export function debtActorFromUser(
  user: { id: string; role: UserRole },
  requestId?: string,
): DebtActor {
  const type =
    user.role === UserRole.ADMIN
      ? OrderActorType.ADMIN
      : user.role === UserRole.VENDOR
        ? OrderActorType.VENDOR
        : OrderActorType.BUYER;
  return { type, userId: user.id, ...(requestId ? { requestId } : {}) };
}
