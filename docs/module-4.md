# Module 4 — Giỏ hàng và Xem trước thanh toán (Cart & Checkout Preview)

Nhánh `feature/cart-checkout` được tạo từ `dev` tại `8a3e9a2`, kế thừa toàn bộ Module 1–3.

## 1. Thiết kế và quy tắc nghiệp vụ

### 1.1. Bảng dữ liệu và Models (Prisma)
- **`Cart`**: Mỗi Buyer sở hữu duy nhất 1 giỏ hàng hoạt động (`buyerId` unique, liên kết `User` có role `BUYER`).
- **`CartItem`**: Dòng sản phẩm trong giỏ, liên kết `cartId` và `productId`, ràng buộc duy nhất `@@unique([cartId, productId])`. Số lượng kiểu `Decimal(18, 3)`.
- **`CheckoutQuote`**: Bản ghi báo giá thanh toán bất biến, gồm `buyerId`, `checkoutType` (`IN_STOCK` | `PREORDER`), `deliveryAddressSnapshot` (JSONB), tổng tiền hàng `merchandiseSubtotalVnd`, phí ship `shippingFeeVnd`, tổng thanh toán `totalVnd`, thời hạn hiệu lực `expiresAt` (mặc định 15 phút), trạng thái sử dụng `consumedAt`.
- **`CheckoutQuoteVendorGroup`**: Phân nhóm sản phẩm theo từng Vendor trong báo giá, ghi nhận tiền hàng và phí vận chuyển riêng cho từng Vendor group.
- **`CheckoutQuoteItem`**: Snapshot bất biến của dòng sản phẩm được báo giá, lưu trữ `publishedRevisionId`, `productNameSnapshot`, `saleUnitSnapshot`, `unitPriceVnd`, `quantity`, `minimumOrderQuantitySnapshot`, `lineSubtotalVnd` và `availabilityAtPreview`.
- Migration: `20261106010000_cart_checkout` đã được áp dụng an toàn vào database PostgreSQL.

### 1.2. Quy tắc tính giá & Tiền tệ
- Đơn giá luôn được lấy từ `publishedRevision` đã được Admin phê duyệt hiện hành.
- Thành tiền từng dòng: `lineSubtotalVnd = unitPriceVnd * quantity` làm tròn đến số nguyên đồng bằng thuật toán `ROUND_HALF_UP` (thông qua `Prisma.Decimal`).
- Tiền hàng Vendor Group là tổng thành tiền các dòng sản phẩm của Vendor đó.
- Tổng tiền hàng báo giá: `merchandiseSubtotalVnd = sum(vendorGroup.merchandiseSubtotalVnd)`.
- Không sử dụng số thực floating-point cho các phép toán tiền tệ.

### 1.3. Tính phí vận chuyển (Shipping Quote Provider)
- Sử dụng interface có thể tiêm phụ thuộc `ShippingQuoteProvider` (token `SHIPPING_QUOTE_PROVIDER`).
- Triển khai mặc định: `DemoShippingQuoteProvider` với phí demo cấu hình qua `DEMO_SHIPPING_FEE_PER_VENDOR_VND` (mặc định 30,000 VND / Vendor group).
- Tổng phí vận chuyển của báo giá là tổng phí ship của tất cả các Vendor group trong báo giá đó.

### 1.4. Phân loại khả dụng & Tách báo giá hỗn hợp (Mixed Checkout)
- **IN_STOCK**: Khi tồn kho khả dụng (`onHandQuantity - reservedQuantity >= quantity`) và sản phẩm đủ điều kiện bán.
- **PREORDER**: Khi tồn kho khả dụng `< quantity` nhưng sản phẩm bật `preorderEnabled = true`.
- **UNAVAILABLE**: Khi sản phẩm bị ẩn/lưu trữ, danh mục không hoạt động, Vendor không đủ điều kiện bán, hoặc thiếu hàng mà không bật đặt trước.
- **Tách báo giá hỗn hợp**: Nếu người mua chọn các sản phẩm mà một phần là `IN_STOCK` và một phần là `PREORDER`, hệ thống tự động sinh **2 CheckoutQuote độc lập** (1 quote IN_STOCK và 1 quote PREORDER) với các nhóm Vendor và phí ship tương ứng, không gộp chung vòng đời thanh toán.

### 1.5. Ranh giới hệ thống (Non-goals)
- Module 4 chỉ dừng ở **Checkout Preview & Báo giá**.
- Tuyệt đối **KHÔNG** tạo đơn hàng (`ParentOrder`/`VendorOrder`).
- **KHÔNG** giữ trước tồn kho (`reservedQuantity` giữ nguyên).
- **KHÔNG** thu tiền hoặc tích hợp cổng thanh toán.

---

## 2. Hợp đồng tích hợp bàn giao cho Module 5 (`CheckoutQuoteContractService`)

Cung cấp interface và service nội bộ tại `src/modules/cart/contracts/checkout-quote.contract.ts`:
- **`getQuoteById(quoteId, buyerId, tx)`**: Đọc chi tiết báo giá và xác thực quyền sở hữu của Buyer.
- **`validateQuoteForOrderCreation(quoteId, buyerId, tx)`**: Kiểm tra toàn diện báo giá trước khi tạo đơn:
  - Báo giá còn trong thời hạn (`now <= expiresAt`).
  - Báo giá chưa từng được sử dụng (`consumedAt == null`).
  - Sản phẩm còn `ACTIVE`, category còn hoạt động.
  - Revision và đơn giá đã duyệt không bị thay đổi so với snapshot (nếu thay đổi sẽ trả về `PRODUCT_PRICE_CHANGED` hoặc `CHECKOUT_REVALIDATION_REQUIRED`).
  - Nhà cung cấp vẫn đủ điều kiện bán hàng (`VENDOR_NOT_ELIGIBLE`).
  - Tồn kho khả dụng vẫn đáp ứng đủ điều kiện của loại đơn (`INSUFFICIENT_STOCK`).
- **`markQuoteConsumed(quoteId, tx)`**: Cập nhật `consumedAt = now` nguyên tử trong cùng transaction tạo đơn hàng của Module 5 để chống tạo đơn trùng lặp.

---

## 3. Danh sách REST API Module 4 (Prefix: `/api/v1`)

| Nhóm | Phương thức | Endpoint | Quyền | Mô tả |
|---|---|---|---|---|
| **Cart** | `GET` | `/cart` | `BUYER` | Xem giỏ hàng cá nhân, kiểm tra revalidation giá, MOQ, tồn kho và các vấn đề khả dụng |
| **Cart** | `POST` | `/cart/items` | `BUYER` | Thêm sản phẩm vào giỏ hàng (tự động cộng dồn nếu sản phẩm đã có trong giỏ) |
| **Cart** | `PATCH` | `/cart/items/:itemId` | `BUYER` | Cập nhật số lượng của một dòng sản phẩm trong giỏ |
| **Cart** | `DELETE` | `/cart/items/:itemId` | `BUYER` | Xóa một dòng sản phẩm khỏi giỏ hàng |
| **Cart** | `DELETE` | `/cart` | `BUYER` | Xóa sạch toàn bộ sản phẩm trong giỏ hàng |
| **Checkout** | `POST` | `/checkout/preview` | `BUYER` | Tạo báo giá xem trước thanh toán (Checkout Quote) cho các sản phẩm được chọn (tách IN_STOCK và PREORDER nếu hỗn hợp) |
| **Checkout** | `GET` | `/checkout/quotes/:quoteId` | `BUYER` | Xem chi tiết báo giá thanh toán theo ID kèm trạng thái hết hạn / đã sử dụng |

---

## 4. Tham số cấu hình môi trường mới

Bổ sung vào `.env.example`, `.env` và `.env.demo`:
```env
DEMO_SHIPPING_FEE_PER_VENDOR_VND=30000
CHECKOUT_QUOTE_TTL_MINUTES=15
```

---

## 5. Kết quả kiểm tra và Nghiệm thu

- **Prisma validate**: Đạt (`The schema at prisma\schema.prisma is valid 🚀`).
- **TypeScript strict (`typecheck`)**: Đạt (0 lỗi).
- **ESLint**: Đạt (0 lỗi, 0 cảnh báo).
- **Vitest Unit/Integration Tests**: **14 test files passed (95/95 tests passed)**:
  - `src/modules/cart/services/cart.service.spec.ts`: 10 tests passed (kiểm tra thêm, cộng dồn, kiểm tra MOQ, kiểm tra đơn vị nguyên/thập phân, kiểm tra Vendor eligibility, tính toán tiền làm tròn HALF_UP).
  - `src/modules/cart/services/checkout.service.spec.ts`: 7 tests passed (kiểm tra phân nhóm Vendor, tách báo giá hỗn hợp IN_STOCK/PREORDER, tính phí ship từng vendor, kiểm tra quyền sở hữu, không tạo Order hay reserve kho).
  - `src/modules/cart/contracts/checkout-quote.contract.spec.ts`: 6 tests passed (kiểm tra contract Module 5: revalidation giá đổi, hết hạn quote, đã consume quote, thiếu hàng, consume nguyên tử).
  - Toàn bộ 72 test cũ của Module 1–3 tiếp tục pass 100% không bị regression.
- **Production build (`npm run build`)**: Biên dịch thành công 100%.
- **Database Migration**: Đã áp dụng `20261106010000_cart_checkout` lên Neon `kaggri_dev_demo` thành công.
