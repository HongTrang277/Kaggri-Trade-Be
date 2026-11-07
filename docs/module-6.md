# Module 6 — Payments

Thanh toán **mô phỏng** cho Kaggri Trade: chỉ thanh toán trước 100%, không COD, không kết nối ngân hàng và không có tiền thật được chuyển. Provider duy nhất là `MOCK`; `PaymentProvider` là ranh giới để gắn cổng thật về sau.

Tài liệu này dành cho người phát triển backend và các module 7, 8, 9.

## 1. Nguyên tắc thiết kế

- **Một điểm tuần tự hóa:** mọi thay đổi thanh toán, hết hạn và hủy đơn đều khóa hàng `parent_orders` bằng `FOR UPDATE` trước khi đọc trạng thái, nên giữa thanh toán và hết hạn chỉ một bên thắng.
- **Một transaction:** khoản thu, attempt, payment, trạng thái đơn, phân bổ và audit cùng thành công hoặc cùng rollback.
- **Ràng buộc ở database:** partial unique index bảo đảm tối đa một khoản thu thành công, một attempt thành công và một attempt đang mở cho mỗi thanh toán.
- **Module 5 vẫn sở hữu vòng đời đơn:** Module 6 chỉ đổi trạng thái đơn qua `PaymentIntegrationContractService`. Module 5 thông báo cho Module 6 qua `OrderPaymentLifecycleHooks`, chạy trong cùng transaction đóng đơn.
- **Không mất dấu tiền:** tiền về khi đơn không còn hợp lệ vẫn được ghi nhận và tạo nghĩa vụ hoàn tiền, không hồi sinh đơn.

## 2. Trạng thái

`Payment` là nghĩa vụ thu tiền của một đơn, tách biệt với từng lần thử.

| Payment | Ý nghĩa |
|---|---|
| `UNPAID` | Chưa có lần thử đang mở |
| `PENDING` | Có lần thử đang mở |
| `PAID` | Đã thu và đơn hợp lệ |
| `REFUND_REQUIRED` | Đã thu nhưng phải hoàn (Admin hủy đơn đã thanh toán hoặc tiền về muộn) |
| `PARTIALLY_REFUNDED` / `REFUNDED` | Đã hoàn một phần / toàn bộ |
| `CLOSED` | Đơn đã đóng và chưa thu tiền |

| PaymentAttempt | Ý nghĩa |
|---|---|
| `PENDING` | Đang chờ kết quả, tối đa một attempt cho mỗi thanh toán |
| `SUCCEEDED` | Provider xác nhận đã thu |
| `FAILED` | Thất bại; không ảnh hưởng đơn, Buyer thử lại bằng `Idempotency-Key` mới |
| `EXPIRED` | Attempt hết hạn hoặc đơn đã đóng |

Hạn của attempt không bao giờ vượt `paymentExpiresAt` của đơn. Attempt quá hạn nhưng đơn còn hạn được đóng khi Buyer khởi tạo lần tiếp theo; nếu provider báo thành công trong lúc đơn còn hạn thì khoản thu vẫn hợp lệ.

### Xử lý kết quả từ provider

| Tình huống | Kết quả (`outcome`) | Trạng thái đơn |
|---|---|---|
| Thành công, đơn hợp lệ | `CAPTURED` | `PAID` |
| Cùng sự kiện gửi lại | `DUPLICATE`, không ghi gì thêm | Không đổi |
| Sự kiện khác nhưng attempt đã thành công | `IGNORED` | Không đổi |
| Thất bại | `FAILED` | Không đổi |
| Thất bại sau khi đã thành công | `IGNORED`, không hoàn tác | Không đổi |
| Thành công nhưng đơn hết hạn, đã hủy hoặc mất giữ tồn kho | `RECONCILIATION_REQUIRED`, ghi khoản thu, Payment `REFUND_REQUIRED` | Không hồi sinh; `paymentStatus` = `REFUND_REQUIRED` |
| Sai số tiền | `RECONCILIATION_REQUIRED`, không ghi khoản thu, attempt `FAILED` | Không đổi |
| Thành công từ attempt thứ hai sau khi đã có khoản thu | `RECONCILIATION_REQUIRED`, không ghi khoản thu thứ hai | Không đổi |

## 3. REST API

Tiền tố `/api/v1`, dùng envelope `{ data, meta }` hiện có.

**Buyer**

| Method | Đường dẫn | Ghi chú |
|---|---|---|
| POST | `/payments/orders/:orderId/initiate` | Bắt buộc `Idempotency-Key`; không nhận số tiền |
| GET | `/payments/orders/:orderId` | Tình trạng, thời gian còn lại, tóm tắt hoàn tiền |
| GET | `/payments/:paymentId/attempts` | Các lần thử |
| GET | `/payments/:paymentId/transactions` | Lịch sử thu và hoàn |

**Admin**

| Method | Đường dẫn | Ghi chú |
|---|---|---|
| GET | `/admin/payments` | Lọc theo `status`, `buyerId`, `orderNumber`, `requiresReconciliation`, `fromDate`, `toDate` |
| GET | `/admin/payments/:paymentId` | Chi tiết, phân bổ, hoàn tiền, audit, cờ đối soát |
| GET | `/admin/payments/:paymentId/audit-trail` | Lịch sử audit |
| POST | `/admin/payments/:paymentId/reconcile` | Bắt buộc lý do; chỉ gỡ cờ đối soát, không đánh dấu đã thanh toán |
| POST | `/admin/payments/:paymentId/refunds` | Hoàn phần còn lại khi Payment ở `REFUND_REQUIRED`; bắt buộc `Idempotency-Key` |
| POST | `/admin/payments/refunds/:refundId/retry` | Thử lại lệnh thất bại; lệnh đã thành công không hoàn lần hai |

**Chỉ dùng khi phát triển** (không được đăng ký trong production)

| Method | Đường dẫn | Quyền |
|---|---|---|
| POST | `/dev/mock-payments/:attemptId/resolve` với `result`: `SUCCESS`, `FAILURE`, `PENDING`, `EXPIRED` | Buyer sở hữu đơn hoặc Admin |
| POST | `/dev/mock-payments/orders/:orderId/expire-now` | Buyer sở hữu đơn hoặc Admin |
| POST | `/dev/mock-payments/refunds/:refundId/execute` với `result`: `SUCCESS`, `FAILURE` | Admin |

Các route này chỉ tồn tại khi đồng thời có: `ENABLE_MOCK_PAYMENT_ENDPOINTS=true`, `PAYMENT_PROVIDER=MOCK`, `NODE_ENV` là `development` hoặc `test`, và tên database có đoạn `dev`, `test` hoặc `demo`. Ứng dụng từ chối khởi động nếu bật cờ này trong production.

## 4. Cấu hình

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PAYMENT_PROVIDER` | `MOCK` | Giá trị khác làm ứng dụng từ chối khởi động |
| `ENABLE_MOCK_PAYMENT_ENDPOINTS` | `false` | Bật route mô phỏng |
| `PAYMENT_ATTEMPT_TTL_MINUTES` | `15` | Hạn của một attempt, vẫn bị giới hạn bởi hạn của đơn |
| `ORDER_EXPIRY_SWEEP_INTERVAL_SECONDS` | `60` (`0` khi `NODE_ENV=test`) | Chu kỳ Module 5 quét đơn hết hạn; `0` là tắt |

## 5. Kiểm thử qua Swagger

Bật `ENABLE_MOCK_PAYMENT_ENDPOINTS=true` trên database phát triển, chạy migration rồi mở `/api/docs`.

**Thanh toán thành công (Buyer)**

1. `POST /cart/items`, `POST /checkout/preview`, rồi `POST /orders` với `Idempotency-Key`.
2. `POST /payments/orders/{orderId}/initiate` với `Idempotency-Key` mới, lấy `attemptId`.
3. `POST /dev/mock-payments/{attemptId}/resolve` với `{ "result": "SUCCESS" }`.
4. `GET /orders/{orderId}` thấy `PAID`; Vendor gọi được API bắt đầu chuẩn bị hàng.

**Thất bại và thử lại:** gửi `FAILURE` ở bước 3, rồi lặp lại bước 2 với khóa mới.

**Tiền về muộn:** sau bước 2 gọi `POST /dev/mock-payments/orders/{orderId}/expire-now`, rồi gửi `SUCCESS`. Đơn vẫn `PAYMENT_EXPIRED`, Admin thấy `requiresReconciliation = true` và hoàn được qua `POST /admin/payments/{paymentId}/refunds`.

**Hoàn tiền (Admin):** `POST /admin/orders/{orderId}/cancel` với đơn đã thanh toán, rồi `POST /admin/payments/{paymentId}/refunds`. Kiểm thử nhánh lỗi bằng `POST /dev/mock-payments/refunds/{refundId}/execute` với `FAILURE`, sau đó `POST /admin/payments/refunds/{refundId}/retry`.

## 6. Tích hợp với các module sau

**Module 7 (giao nhận):** dựa vào trạng thái `PAID`/`PREPARING` của VendorOrder như hiện tại, không đọc trạng thái từ phản hồi frontend.

**Module 8 (tranh chấp):** quyết định và phê duyệt khoản hoàn, rồi gọi `PaymentRefundService`:

- `createApprovedRefund({ paymentId, refundReference, amountVnd, reason, approvedByUserId, actor, vendorOrderShares })`: `vendorOrderShares` bắt buộc khi hoàn một phần trên đơn nhiều Vendor.
- `executeRefund(refundId, actor)`.
- `getRefund(refundId)`.

**Module 9 (công nợ):** đọc dữ liệu, không ghi vào các bảng này.

- `payment_allocations`: khoản thu thuộc từng VendorOrder. Đây không phải bản ghi đã trả Vendor.
- `payment_refund_allocations`: khoản giảm theo từng VendorOrder khi hoàn tiền.
- `payment_audit_events.action`: `PAYMENT_INITIATED`, `PAYMENT_SUCCEEDED`, `PAYMENT_FAILED`, `PAYMENT_EXPIRED`, `PAYMENT_REQUIRES_RECONCILIATION`, `REFUND_REQUESTED`, `REFUND_SUCCEEDED`, `REFUND_FAILED`.

Thanh toán thành công không đánh dấu Vendor đã được trả và không ghi nhận hoa hồng. Repo hiện chưa có dữ liệu chính sách hoa hồng nên Module 6 không lưu tham chiếu nào; Module 9 cần bổ sung chính sách này.

## 7. Giới hạn đã biết

- Chỉ có provider mô phỏng. Khi gắn cổng thật cần tách lời gọi mạng ra khỏi transaction đang giữ khóa đơn, xác thực chữ ký webhook và bổ sung truy vấn trạng thái từ provider.
- Cờ `requiresReconciliation` chỉ lưu lý do gần nhất; toàn bộ lịch sử nằm trong audit và `payment_events`.
- Tính chất append-only của audit được bảo đảm ở tầng ứng dụng, chưa có trigger ở database.
- Cancel của Admin vẫn cho phép mọi trạng thái như Module 5 đang làm, kể cả đơn đã giao; Module 7/8 cần giới hạn lại khi có quy trình giao nhận.
- `allocateStock` và `readyToShip` của Module 5 chưa khóa `ParentOrder` nên vẫn có thể chạy chồng với thao tác hủy đơn của Admin.
