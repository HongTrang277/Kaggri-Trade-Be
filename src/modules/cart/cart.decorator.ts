import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

export function CartApiErrors() {
  return applyDecorators(
    ...[
      [400, 'Dữ liệu đầu vào hoặc số lượng không hợp lệ'],
      [401, 'Cần đăng nhập tài khoản Buyer'],
      [403, 'Không có quyền truy cập hoặc nhà cung cấp không đủ điều kiện bán'],
      [404, 'Không tìm thấy dòng sản phẩm hoặc báo giá'],
      [409, 'Xung đột trạng thái sản phẩm, giá thay đổi hoặc không đủ tồn kho'],
      [410, 'Báo giá đã hết hạn hiệu lực'],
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
