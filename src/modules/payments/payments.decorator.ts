import { applyDecorators, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { ApiErrorResponse } from '../../common/swagger/api-response.decorators.js';
import type { RequestWithId } from '../../common/middleware/request-id.middleware.js';

export const RequestId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<RequestWithId>().requestId,
);

export function PaymentsApiErrors(): ClassDecorator & MethodDecorator {
  return applyDecorators(
    ApiErrorResponse(400, 'Dữ liệu đầu vào không hợp lệ hoặc thiếu Idempotency-Key'),
    ApiErrorResponse(401, 'Cần đăng nhập'),
    ApiErrorResponse(403, 'Không có quyền với thanh toán hoặc đơn hàng này'),
    ApiErrorResponse(404, 'Không tìm thấy đơn hàng, thanh toán hoặc lần thử'),
    ApiErrorResponse(409, 'Xung đột trạng thái: PAYMENT_NOT_ALLOWED, IDEMPOTENCY_KEY_CONFLICT, REFUND_NOT_ALLOWED, REFUND_AMOUNT_EXCEEDED'),
    ApiErrorResponse(410, 'PAYMENT_EXPIRED: đơn hàng đã quá hạn thanh toán'),
  );
}

export const ApiPaymentIdempotencyKey = (description: string): MethodDecorator =>
  ApiHeader({ name: 'Idempotency-Key', required: true, description, example: '550e8400-e29b-41d4-a716-446655440000' });
