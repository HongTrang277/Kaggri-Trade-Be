import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';

export function ProductApiErrors() {
  return applyDecorators(...[
    [400, 'Dữ liệu đầu vào không hợp lệ'], [401, 'Cần đăng nhập'],
    [403, 'Không đúng vai trò hoặc nhà cung cấp chưa đủ điều kiện bán'],
    [404, 'Không tìm thấy tài nguyên được phép truy cập'],
    [409, 'Xung đột revision, thao tác đồng thời hoặc tồn kho không đủ'],
    [422, 'Thông tin sản phẩm chưa hợp lệ để gửi xét duyệt'],
  ].map(([status, description]) => ApiResponse({ status: Number(status), description: String(description), schema: {
    type: 'object', properties: {
      error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: { type: 'object', additionalProperties: true } } },
      meta: { type: 'object', properties: { requestId: { type: 'string' } } },
    },
  } })));
}
