# Đơn định kỳ

Buyer đặt lịch mua lặp lại một sản phẩm của một Vendor. Hệ thống mở từng kỳ giao trước ngày giao 2 ngày; Buyer xác nhận thì kỳ đó thành đơn hàng thông thường. Không có đơn nào được tạo hoặc trừ tiền tự động.

## Luồng

1. Buyer tạo lịch: sản phẩm, số lượng mỗi kỳ, thứ giao, lặp mỗi 1 hoặc 2 tuần, ngày bắt đầu và kết thúc (tối đa 1 năm), địa chỉ. Trạng thái `PENDING_VENDOR`.
2. Vendor nhận (`ACTIVE`) hoặc từ chối kèm lý do (`REJECTED`). Vendor chỉ thấy tỉnh giao hàng.
3. Tác vụ nền mở kỳ giao (`AWAITING_BUYER`) khi còn tối đa 2 ngày. Hết ngày cuối, lịch chuyển `COMPLETED`.
4. Buyer xác nhận kỳ: hệ thống tạo báo giá theo giá, tồn kho và phí giao hiện tại, rồi Buyer thanh toán tại trang checkout với đủ các hình thức trả trước và mua chịu. Kỳ chuyển `ORDERED`.
5. Kỳ không xác nhận trước ngày giao thành `EXPIRED`; Buyer cũng có thể bỏ qua (`SKIPPED`).

Buyer có thể tạm dừng, chạy lại hoặc hủy lịch. Hủy lịch bỏ qua các kỳ đang chờ, không ảnh hưởng đơn đã tạo.

## Quy tắc đảm bảo

- Mỗi lịch chỉ có một kỳ cho mỗi ngày: khóa duy nhất `(recurringOrderId, deliveryDate)`, và tác vụ nền khóa hàng khi mở kỳ nên nhiều tiến trình chạy cùng lúc không tạo trùng.
- Mỗi kỳ có tối đa một đơn: `OrdersService.createOrder` chuyển `AWAITING_BUYER → ORDERED` trong cùng transaction tạo đơn. Báo giá song song của cùng một kỳ nhận lỗi 409.
- Ngày giao tính theo lịch Việt Nam. Ngày đã trôi qua khi máy chủ ngừng chạy thì bỏ qua, không tạo bù.

## API

| Vai trò | Endpoint |
|---|---|
| BUYER | `POST /recurring-orders`, `GET /recurring-orders` |
| BUYER | `POST /recurring-orders/:id/pause`, `/resume`, `/cancel` |
| BUYER | `POST /recurring-orders/occurrences/:id/quote`, `/skip` |
| VENDOR | `GET /vendor/recurring-orders`, `POST /vendor/recurring-orders/:id/accept`, `/reject` |

`RECURRING_ORDER_SWEEP_INTERVAL_SECONDS` đặt chu kỳ quét (mặc định 60 giây, `0` là tắt).

## Giới hạn hiện tại

- Mỗi lịch một sản phẩm; Vendor chưa đề xuất giá khác hoặc rút khỏi lịch đã nhận.
- Chưa có thông báo đẩy hoặc email; Buyer xem kỳ chờ xác nhận tại trang Đơn định kỳ.
- Đơn của kỳ bị hủy hoặc quá hạn thanh toán thì kỳ đó không mở lại.
- Ứng dụng di động chưa dùng API này.
