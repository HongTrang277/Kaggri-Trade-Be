import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

export function OrdersApiErrors() {
  return applyDecorators(
    ...[
      [400, 'Dữ liệu đầu vào hoặc trạng thái chuyển tiếp không hợp lệ'],
      [401, 'Cần đăng nhập'],
      [403, 'Không có quyền truy cập hoặc thao tác trên đơn hàng này'],
      [404, 'Không tìm thấy đơn hàng'],
      [409, 'Xung đột trạng thái đơn hàng, kho không đủ hoặc khóa idempotency'],
      [410, 'Báo giá hoặc đơn hàng đã hết hạn hiệu lực'],
    ].map(([status, description]) =>
      ApiResponse({
        status: Number(status),
        description: String(description),
        schema: {
          type: 'object',
          properties: {
            error: {
              type: 'object',
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                details: { type: 'object', additionalProperties: true },
              },
            },
            meta: {
              type: 'object',
              properties: {
                requestId: { type: 'string' },
              },
            },
          },
        },
      }),
    ),
  );
}
