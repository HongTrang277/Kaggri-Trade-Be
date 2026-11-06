# Module 5 — Quản lý Đơn hàng, Đa nhà cung cấp & Giữ trước Tồn kho (Order Management, Multi-Vendor & Inventory Reservation)

Nhánh `feature/order-management` được tạo từ `feature/cart-checkout`, hoàn thành toàn bộ yêu cầu của Module 5.

## 1. Thiết kế và Quy tắc nghiệp vụ cốt lõi

### 1.1. Cấu trúc Đơn hàng Đa Nhà cung cấp (ParentOrder — VendorOrder)
- **`ParentOrder` (Đơn hàng cha)**: Đại diện cho toàn bộ giao dịch mua sắm của Người mua từ báo giá (`CheckoutQuote`).
  - Lưu thông tin tài chính tổng thể: `merchandiseSubtotalVnd`, `shippingFeeVnd`, `totalVnd`.
  - Quản lý trạng thái vòng đời tổng: `ParentOrderStatus` (`PENDING_PAYMENT`, `AWAITING_VENDOR_CONFIRMATION`, `READY_FOR_PAYMENT`, `PAID`, `PROCESSING`, `READY_TO_SHIP`, `SHIPPED`, `DELIVERED`, `COMPLETED`, `CANCELLED`, `PAYMENT_EXPIRED`, `CONFIRMATION_EXPIRED`).
  - Quản lý trạng thái thanh toán trả trước 100%: `PaymentStatus` (`NOT_REQUESTED`, `PENDING`, `SUCCEEDED`, `FAILED`, `EXPIRED`, `REFUND_REQUIRED`, `REFUNDED`).
  - Lưu snapshot địa chỉ nhận hàng (`deliveryAddressSnapshot`).
  - Đặt thời hạn thanh toán (`paymentExpiresAt`) và thời hạn xác nhận đặt trước (`confirmationExpiresAt`).
- **`VendorOrder` (Đơn hàng con theo từng Nhà cung cấp)**: Tách riêng cho từng Vendor group trong báo giá.
  - Mang mã đơn hàng phân cấp dạng `PO-YYYYMMDD-XXXX-01`, `PO-YYYYMMDD-XXXX-02`.
  - Lưu tổng tiền hàng và phí vận chuyển riêng cho Vendor đó.
  - Theo dõi tiến trình xử lý hàng: `VendorOrderStatus` (`AWAITING_CONFIRMATION`, `CONFIRMED`, `PENDING_PAYMENT`, `PAID`, `PREPARING`, `READY_TO_SHIP`, `SHIPPED`, `DELIVERED`, `COMPLETED`, `CANCELLED`).
- **`OrderItem` (Chi tiết dòng sản phẩm trong đơn con)**:
  - Lưu snapshot giá bán `unitPriceVnd`, số lượng `quantity`, đơn vị `saleUnitSnapshot`, thành tiền `lineSubtotalVnd`.
  - Liên kết với bản ghi giữ tồn kho `InventoryReservation`.

---

### 1.2. Ràng buộc 100% Prepayment & Nghiêm cấm COD
- Hệ thống áp dụng **100% Trả trước (Prepayment)** qua cổng thanh toán số.
- Tuyệt đối **không hỗ trợ** hình thức Thu hộ tiền mặt khi giao hàng (Cash on Delivery - COD).
- Vendor chỉ được phép bắt đầu chuẩn bị hàng (`prepareOrder`) sau khi `ParentOrder` đã có `paymentStatus = SUCCEEDED` và trạng thái đơn chuyển sang `PAID`.

---

### 1.3. Tính lũy đẳng (Idempotency Key) khi Đặt hàng
- Header bắt buộc khi tạo đơn hàng: `Idempotency-Key` (chuỗi ký tự duy nhất do Client/Front-end sinh ra).
- Hệ thống băm SHA-256 payload `{ buyerId, checkoutQuoteId }` và lưu trong bảng `order_idempotency_records`:
  - Nếu gửi lại cùng một `Idempotency-Key` với cùng payload: Trả về kết quả đơn hàng đã tạo trước đó mà không thực hiện tạo trùng đơn.
  - Nếu gửi lại cùng một `Idempotency-Key` nhưng nội dung payload khác nhau: Ném lỗi `IDEMPOTENCY_KEY_CONFLICT` (HTTP 409 Conflict).

---

### 1.4. Cơ chế Giữ kho Nguyên tử (Atomic Inventory Reservation)
- Áp dụng ngay khi tạo đơn hàng **IN_STOCK**:
  - Thực thi câu lệnh SQL có điều kiện nguyên tử cấp cơ sở dữ liệu trên bảng `product_inventories`:
    ```sql
    UPDATE "product_inventories"
    SET "reservedQuantity" = "reservedQuantity" + $qty,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "productId" = $productId
      AND ("onHandQuantity" - "reservedQuantity") >= $qty
    ```
  - Nếu tồn kho khả dụng không đủ, giao dịch bị rollback và ném lỗi `INSUFFICIENT_STOCK`.
  - Nếu đủ hàng, tạo bản ghi `InventoryReservation` với trạng thái `ACTIVE` liên kết với `OrderItem`.
- Khi đơn hàng bị hủy hoặc quá thời hạn thanh toán (15 phút):
  - Hệ thống tự động giải phóng tồn kho: giảm `reservedQuantity` tương ứng và đánh dấu bản ghi `ReservationStatus.RELEASED`.

---

### 1.5. Quy tắc Xác nhận Đặt trước (All-or-Nothing Preorder Confirmation)
- Đối với đơn hàng **PREORDER**, trạng thái ban đầu là `AWAITING_VENDOR_CONFIRMATION` và chưa giữ tồn kho:
  - Tất cả các Vendor liên quan có cửa sổ thời gian 24 giờ (`confirmationExpiresAt`) để xác nhận khả năng cung ứng (`confirmPreorder`) kèm thời gian dự kiến giao hàng (`estimatedReadyAt`).
  - **Quy tắc Tất-cả-hoặc-Không (All-or-Nothing)**:
    - Nếu **TẤT CẢ** Vendor trong đơn đều xác nhận: `ParentOrder` tự động chuyển sang `READY_FOR_PAYMENT`, kích hoạt thời hạn thanh toán 15 phút (`paymentExpiresAt`).
    - Nếu **BẤT KỲ VENDOR NÀO** từ chối (`rejectPreorder` kèm lý do): Toàn bộ `ParentOrder` chuyển sang `CANCELLED`, và toàn bộ các đơn con khác của các Vendor còn lại bị hủy ngay lập tức (`CANCELLED`).
    - Nếu hết 24 giờ mà chưa đủ xác nhận: Hệ thống tự động chuyển `ParentOrder` sang `CONFIRMATION_EXPIRED`.

---

### 1.6. Xử lý Hết hạn Đơn hàng (Order Expiry Service)
- Định kỳ quét tự động và thu hồi tài nguyên:
  - Đơn quá hạn thanh toán 15 phút: Chuyển sang `PAYMENT_EXPIRED`, hủy các đơn con và giải phóng toàn bộ số tồn kho đã giữ.
  - Đơn đặt trước quá hạn 24 giờ chưa đủ xác nhận: Chuyển sang `CONFIRMATION_EXPIRED`, hủy các đơn con.

---

## 2. Hợp đồng Tích hợp Thanh toán cho Module 6 (`PaymentIntegrationContractService`)

Cung cấp interface và service nội bộ tại `src/modules/orders/contracts/payment-integration.contract.ts`:
- **`getPayableOrder(orderId)`**:
  - Trả về thông tin đơn hàng, số tiền cần thanh toán `totalVnd`, trạng thái `isPayable`.
  - Kiểm tra xem đơn còn trong hạn thanh toán (`now <= paymentExpiresAt`) và đúng trạng thái (`PENDING_PAYMENT` hoặc `READY_FOR_PAYMENT`).
- **`applyPaymentSucceeded(orderId, paymentReference, amountVnd)`**:
  - Xác thực số tiền thanh toán khớp chính xác với `totalVnd`.
  - Cập nhật nguyên tử: `ParentOrder.status = PAID`, `ParentOrder.paymentStatus = SUCCEEDED`, chuyển tất cả `VendorOrder.status = PAID`.
  - Ghi nhật ký lịch sử trạng thái kèm mã giao dịch thanh toán từ cổng.
  - Hỗ trợ tính lũy đẳng: Nếu đơn đã được ghi nhận thanh toán trước đó, trả về thành công ngay lập tức.
- **`applyPaymentFailed(orderId, paymentReference, reason)`**:
  - Ghi nhận lịch sử giao dịch thất bại để người mua có thể thử thanh toán lại trước khi hết hạn 15 phút.

---

## 3. Cấu trúc Thư mục Module 5

```
src/modules/orders/
├── contracts/
│   ├── payment-integration.contract.ts         # Hợp đồng bàn giao cho Module 6 (Cổng thanh toán)
│   └── payment-integration.contract.spec.ts    # Test suite cho hợp đồng thanh toán
├── controllers/
│   ├── buyer-orders.controller.ts              # API dành cho Người mua (BUYER)
│   ├── vendor-orders.controller.ts             # API dành cho Nhà cung cấp (VENDOR)
│   └── admin-orders.controller.ts              # API dành cho Quản trị viên (ADMIN)
├── dto/
│   ├── create-order.dto.ts                     # DTO tạo đơn hàng và header Idempotency
│   ├── order-query.dto.ts                      # DTO lọc và phân trang đơn hàng
│   ├── order-response.dto.ts                   # DTO trả về chi tiết đơn cha, đơn con, lịch sử
│   └── vendor-order-actions.dto.ts             # DTO xác nhận/từ chối/hủy đơn
├── services/
│   ├── inventory-reservation.service.ts        # Dịch vụ giữ và giải phóng kho nguyên tử
│   ├── inventory-reservation.service.spec.ts   # Test suite giữ và giải phóng tồn kho
│   ├── order-expiry.service.ts                 # Dịch vụ quét và xử lý đơn quá hạn thanh toán/xác nhận
│   ├── order-expiry.service.spec.ts            # Test suite xử lý hết hạn
│   ├── order-number.generator.ts               # Bộ sinh mã đơn hàng chuẩn PO-YYYYMMDD-XXXX
│   ├── orders.service.ts                       # Dịch vụ xử lý đơn hàng tổng thể (Buyer & Admin)
│   ├── orders.service.spec.ts                  # Test suite đặt hàng, hủy đơn, lũy đẳng
│   ├── vendor-orders.service.ts                # Dịch vụ xử lý đơn hàng phía Nhà cung cấp
│   └── vendor-orders.service.spec.ts           # Test suite quy tắc Preorder All-or-Nothing
├── orders.decorator.ts                         # Decorator Swagger phản hồi lỗi chuẩn
└── orders.module.ts                            # Khai báo NestJS Module
```

---

## 4. Tổng kết Danh sách API Module 5

### 4.1. Dành cho Người mua (Role: `BUYER`) — Prefix: `/buyer/orders`

| Phương thức | Đường dẫn API | Header / Params / Body | Mô tả chức năng |
| :--- | :--- | :--- | :--- |
| `POST` | `/buyer/orders` | **Header**: `Idempotency-Key` (bắt buộc)<br>**Body**: `{ "checkoutQuoteId": "uuid" }` | Đặt hàng từ báo giá checkout. Tự động sinh `ParentOrder` và các `VendorOrder`. Giữ kho nguyên tử nếu là đơn `IN_STOCK`. Xóa hàng đã mua khỏi giỏ hàng. |
| `GET` | `/buyer/orders` | **Query**: `status`, `fromDate`, `toDate`, `page`, `limit` | Lấy danh sách lịch sử đơn hàng của chính người mua kèm phân trang. |
| `GET` | `/buyer/orders/:id` | **Param**: `id` (ParentOrder UUID) | Xem thông tin chi tiết đơn hàng (bao gồm danh sách đơn con theo Vendor, từng sản phẩm, địa chỉ và lịch sử trạng thái). |
| `POST` | `/buyer/orders/:id/cancel` | **Param**: `id`<br>**Body**: `{ "reason": "string" }` (tùy chọn) | Người mua chủ động hủy đơn hàng (chỉ áp dụng khi đơn chưa thanh toán hoặc đang chờ Vendor xác nhận). Tự động giải phóng tồn kho đã giữ. |
| `GET` | `/buyer/orders/:id/status-history` | **Param**: `id` | Xem toàn bộ dòng thời gian và nhật ký thay đổi trạng thái của đơn hàng. |

---

### 4.2. Dành cho Nhà cung cấp (Role: `VENDOR`) — Prefix: `/vendor/orders`

| Phương thức | Đường dẫn API | Params / Body | Mô tả chức năng |
| :--- | :--- | :--- | :--- |
| `GET` | `/vendor/orders` | **Query**: `status`, `fromDate`, `toDate`, `page`, `limit` | Danh sách các đơn hàng con (`VendorOrder`) thuộc phạm vi của Nhà cung cấp đăng nhập. |
| `GET` | `/vendor/orders/:id` | **Param**: `id` (VendorOrder UUID) | Xem chi tiết đơn hàng con của nhà cung cấp. |
| `POST` | `/vendor/orders/:id/confirm-preorder` | **Param**: `id`<br>**Body**: `{ "estimatedReadyAt": "ISO date", "vendorNote": "string" }` | Nhà cung cấp xác nhận nguồn cung cho đơn đặt trước. Khi toàn bộ các Vendor trong đơn cha xác nhận, đơn cha chuyển sang `READY_FOR_PAYMENT` (mở hạn 15 phút trả tiền). |
| `POST` | `/vendor/orders/:id/reject-preorder` | **Param**: `id`<br>**Body**: `{ "reason": "string" }` (bắt buộc) | Nhà cung cấp từ chối cung ứng đơn đặt trước. Áp dụng quy tắc All-or-nothing: Hủy toàn bộ đơn cha và hủy tất cả các đơn con khác. |
| `POST` | `/vendor/orders/:id/prepare` | **Param**: `id` | Bắt đầu chuẩn bị hàng đóng gói (chuyển trạng thái sang `PREPARING`). Chỉ thực hiện được sau khi đơn hàng đã thanh toán 100% (`PAID`). |
| `POST` | `/vendor/orders/:id/allocate-stock` | **Param**: `id` | Phân bổ kho thực tế cho đơn đặt trước khi hàng đã thu hoạch/về kho. |
| `POST` | `/vendor/orders/:id/ready-to-ship` | **Param**: `id` | Báo đã sẵn sàng giao hàng cho đối tác vận chuyển (`READY_TO_SHIP`). |

---

### 4.3. Dành cho Quản trị viên (Role: `ADMIN`) — Prefix: `/admin/orders`

| Phương thức | Đường dẫn API | Params / Body | Mô tả chức năng |
| :--- | :--- | :--- | :--- |
| `GET` | `/admin/orders` | **Query**: `status`, `buyerId`, `fromDate`, `toDate`, `page`, `limit` | Tra cứu toàn bộ đơn hàng trong hệ thống kèm bộ lọc đa tiêu chí và phân trang. |
| `GET` | `/admin/orders/:id` | **Param**: `id` (ParentOrder UUID) | Xem chi tiết đơn hàng bất kỳ trong hệ thống. |
| `POST` | `/admin/orders/:id/cancel` | **Param**: `id`<br>**Body**: `{ "reason": "string" }` (bắt buộc) | Admin can thiệp hủy đơn hàng (kèm lý do ghi nhận trong lịch sử kiểm toán), tự động giải phóng tồn kho tương ứng. |
| `GET` | `/admin/orders/:id/status-history` | **Param**: `id` | Xem toàn bộ nhật ký thay đổi trạng thái của đơn hàng phục vụ kiểm toán và khiếu nại. |
