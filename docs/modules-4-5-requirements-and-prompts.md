# Đặc tả và prompt triển khai Module 4 & 5 — Kaggri Trade

> Tài liệu yêu cầu và bàn giao triển khai, không phải báo cáo chức năng đã hoàn thành.
>
> Ngày lập: 06/11/2026. Nguồn: đặc tả Module 4 & 5 do chủ dự án cung cấp.
>
> Module 1–3 đã tích hợp vào `dev`; các API Cart/Checkout/Orders mô tả dưới đây **chưa được triển khai** tại thời điểm lập tài liệu. Mốc tham chiếu: merge Module 3 `5fe1462`, công cụ demo/hướng dẫn nhóm `8a3e9a2`.

## Cách sử dụng tài liệu

- Người phụ trách Module 4 nhận toàn bộ phần **2 — Prompt Module 4**, cùng quy tắc chung ở phần 1 và ghi chú tích hợp bên dưới.
- Người phụ trách Module 5 nhận toàn bộ phần **3 — Prompt Module 5**, đọc phần 1 và contract Module 4 được bàn giao thực tế.
- Các câu “Implement Module ... now” là nội dung prompt để giao việc trong tương lai; việc lưu tài liệu này không yêu cầu bắt đầu code hai module.
- Làm việc trong repository backend hiện có, dùng đường dẫn tương đối. Hướng dẫn clone, cấu hình và Swagger: [team-local-setup.md](team-local-setup.md).
- Tài liệu quy trình giấy tờ Vendor và đề xuất nới duyệt giá trước đây không được coi là chức năng đã triển khai. Hai module này tiếp tục dùng giá của published revision đã duyệt và VendorEligibilityService hiện có.

### Mục lục

1. [Quy tắc nghiệp vụ chung](#1-quy-tắc-nghiệp-vụ-chung-đã-chốt)
2. [Prompt Module 4 — Cart & Checkout Preview](#2-prompt-module-4--cart--checkout-preview)
3. [Prompt Module 5 — Order Management & Inventory Reservation](#3-prompt-module-5--order-management--inventory-reservation)
4. [Hướng dẫn phân công cho hai người](#4-hướng-dẫn-phân-công-cho-hai-người)
5. [Bằng chứng nghiệm thu tích hợp](#5-những-gì-cần-yêu-cầu-hai-người-chứng-minh-khi-nghiệm-thu)
6. [Ghi chú tích hợp và các tham số cần cấu hình](#6-ghi-chú-tích-hợp-và-các-tham-số-cần-cấu-hình)


Hai module này sẽ được phát triển trên backend hiện có sau khi pull repository, kế thừa Module 1–3. Không tạo backend mới, không viết lại các module trước và không yêu cầu người phát triển có cùng cấu trúc thư mục trên máy.

## 1. Quy tắc nghiệp vụ chung đã chốt

| Nội dung               | Quy tắc                                                                      |
| ---------------------- | ---------------------------------------------------------------------------- |
| Phương thức thanh toán | Thanh toán trước 100%, không COD                                             |
| Đơn IN_STOCK           | Tạo đơn → Giữ tồn kho → Buyer thanh toán → Vendor xử lý                      |
| Đơn PREORDER           | Tạo yêu cầu → Vendor xác nhận nguồn cung → Buyer thanh toán → Vendor xử lý   |
| Đơn nhiều Vendor       | Một Parent Order, nhiều Vendor Orders                                        |
| Giá sản phẩm           | Dùng giá thuộc revision đã được Admin phê duyệt                              |
| Giữ tồn kho | IN_STOCK: khi tạo đơn; PREORDER: phân bổ hàng thực sau thanh toán. Không giữ khi thêm giỏ hoặc preview. |
| Preorder               | Không tự xác nhận, không tạo tồn kho ảo                                      |
| Thanh toán             | Module 6 xử lý và xác nhận                                                   |
| Hoa hồng               | Kaggri hưởng hoa hồng trên đơn hoàn tất                                      |
| Công nợ Vendor         | Theo dõi tiền dự kiến phải trả, khoản được thanh toán và khoản đã thanh toán |
| Hoàn tiền              | Quản lý nghĩa vụ hoàn tiền, không coi hủy đơn là đã hoàn tiền                |

### Luồng nghiệp vụ

Module 4 — Cart & Checkout

Giỏ hàng → Kiểm tra sản phẩm → Báo giá → Buyer xác nhận

Module 5 — Tạo Parent Order và Vendor Orders

IN_STOCK

Giữ hàng

Buyer thanh toán

Vendor chuẩn bị hàng

PREORDER

Vendor xác nhận nguồn cung

Buyer thanh toán

Vendor chuẩn bị hàng

Module 7 — Giao nhận

Giao hàng → Buyer xác nhận nhận hàng → Hoàn tất đơn

Module 9 — Hoa hồng và công nợ

Đối soát → Xác định tiền phải trả Vendor → Thanh toán công nợ

Một lưu ý quan trọng: không nhầm tiền đã thu của Buyer với doanh thu của Kaggri. Kaggri là sàn trung gian. Khi Buyer thanh toán, hệ thống phải lưu được số tiền liên quan đến từng Vendor Order để sau này tính hoa hồng, công nợ, điều chỉnh và hoàn tiền.

Module 5 phải chuẩn bị dữ liệu tài chính bất biến cho từng đơn; Module 6 ghi nhận thanh toán và Module 9 triển khai sổ công nợ, đối soát thực sự. Không tự đánh dấu công nợ `SETTLED` khi Buyer vừa trả tiền.

# 2. Prompt Module 4 — Cart & Checkout Preview

Giao toàn bộ nội dung dưới đây cho người phụ trách Module 4.

# KAGGRI TRADE — MODULE 4: CART & CHECKOUT PREVIEW

## ROLE & OBJECTIVE

You are a Senior Backend Engineer implementing Module 4 for Kaggri Trade, an agricultural B2B/B2C marketplace.

Implement the complete Cart and Checkout Preview backend using the existing repository.

This is an implementation task, not a request for architecture suggestions only.

Write working code, Prisma migrations, REST APIs, Swagger documentation, unit tests, E2E tests and technical documentation.

**Module 4 ends at Checkout Preview. It must NOT create Orders, reserve inventory, confirm payments or implement financial settlement.**

## 1. Repository and existing architecture

The developer will clone or pull the existing Kaggri Trade backend repository.

Do not assume a specific absolute directory or operating system.

Before writing code:

1. Inspect the repository and README.
2. Check Git status, branches and migration history.
3. Read `package.json`, Prisma schema and existing module structure.
4. Read:
   - `docs/module-3.md`
   - `docs/data-dictionary-categories.md`
   - `docs/swagger-demo.md`
   - Available SRS/OpenAPI documentation.
5. Inspect authentication, authorization, the existing ProductsService, ProductRevision, ProductInventory and VendorEligibilityService.
6. Inspect database configuration, test setup and response conventions.
7. Confirm Module 3 is integrated into the working branch.

Existing stack:

- NestJS 11
- TypeScript strict
- Prisma ORM 7.10.1
- PostgreSQL on Neon
- JWT + Passport
- Swagger
- Vitest
- npm

Existing modules:

- Module 1: Auth & Users
- Module 2: Vendor Onboarding & Agreements
- Module 3: Products & Inventory

Module 3 already implements:

- Product and ProductRevision
- Published revision with Admin-approved price
- Category and Vendor eligibility
- Product visibility and public catalog
- ProductInventory with Decimal quantities
- Available quantity = onHandQuantity - reservedQuantity
- Preorder configuration
- Product image access control

Reuse the existing implementation.

Do not duplicate pricing rules or create an alternative Product database.

### Git procedure

- Pull the latest relevant backend changes.
- Start from the integration branch containing Modules 1–3.
- Create a feature branch named `feature/cart-checkout`, or follow the team's equivalent naming convention.
- If Module 3 has not yet been merged, establish the dependency explicitly before writing migrations.
- Never discard uncommitted changes.
- Do not push, merge, deploy or modify branch protection automatically.
- Do not apply migrations to the main Neon database without explicit authorization.

## 2. Approved marketplace business rules

Kaggri is an intermediary marketplace.

Buyers may purchase products from multiple Vendors.

Payment policy:

- 100% prepayment.
- NO CASH ON DELIVERY.
- No COD fields, payment options or future COD placeholders.

Two order types exist:

### IN_STOCK

The requested quantity is fully available.

Future workflow:

Checkout → Create Order → Reserve Stock → Buyer Pays → Vendor Processes Order.

### PREORDER

The requested quantity exceeds available stock and the product permits preorder.

Future workflow:

Checkout → Create Preorder → Vendor Confirms Supply → Buyer Pays → Vendor Processes Order.

Module 4 identifies these two cases but does not create either type of Order.

Vendor confirmation and payment implementation belong to Modules 5 and 6.

## 3. Cart persistence

Implement a persistent cart for authenticated BUYER accounts.

Features:

- View cart.
- Add product.
- Update item quantity.
- Remove item.
- Clear cart.
- Persist cart across sessions.
- Support items from multiple Vendors.

Each Buyer has one active cart.

A Product may appear only once in the same cart.

Adding an existing Product should increase its quantity using a clearly documented rule.

CartItems reference stable Product identities.

Do not permanently bind CartItems to a historical price or revision.

When displaying the cart, read the currently approved ProductRevision.

The cart must not automatically delete an item if:

- Product becomes HIDDEN.
- Product becomes ARCHIVED.
- Vendor becomes ineligible.
- Price changes.
- Product becomes unavailable.

Instead, preserve the CartItem and return a useful validation issue so the Buyer can review or remove it.

No stock reservation is allowed during cart operations.

## 4. Product purchase validation

When adding or updating a CartItem, validate:

- Authenticated BUYER.
- Product exists.
- Product has an approved published revision.
- Product visibility is ACTIVE.
- Category is active.
- Vendor remains eligible to sell.
- Quantity is positive.
- Quantity meets MOQ.
- Quantity matches SaleUnit precision.
- Product's current price is valid.
- Requested quantity is acceptable as IN_STOCK or PREORDER.

Existing SaleUnits:

- KG: decimal quantity, maximum 3 fractional digits.
- BAG: integer.
- BOX: integer.
- BUNCH: integer.
- PIECE: integer.

For example:

- 0.5 KG is a valid quantity representation, subject to MOQ.
- 0.5 BOX is invalid.
- MOQ 5 KG means a request for 2 KG cannot be checked out.

Do not use client-provided price, availability or Vendor eligibility flags.

If a previously valid CartItem becomes invalid, the GET Cart response must show the current reason.

## 5. Availability classification

Availability must consider the requested quantity, not only the Catalog's general availability label.

Use:

### IN_STOCK

`availableQuantity >= requestedQuantity`

All other selling conditions must be valid.

### PREORDER

`availableQuantity < requestedQuantity`

and:

`preorderEnabled = true`

All other selling conditions must be valid.

### UNAVAILABLE

Includes:

- Product hidden or archived.
- Vendor not eligible.
- Category inactive.
- No approved revision.
- Invalid quantity or MOQ.
- Insufficient stock and preorder disabled.

Important rules:

1. Cart does not reserve inventory.
2. The entire requested line is treated as PREORDER when stock is insufficient.
3. Do not silently split a product line into partial stock and partial preorder.
4. Do not assume preorder supply is confirmed.
5. Do not automatically convert a stale IN_STOCK quote to PREORDER.
6. Only Module 5 performs final revalidation before order creation.

## 6. Pricing rules

All financial calculations are backend-controlled.

Use the approved `publishedRevision`.

Calculate:

`lineSubtotalVnd = unitPriceVnd × quantity`

Use Prisma Decimal or a precise decimal library.

Round to whole VND using ROUND_HALF_UP at the line-item level.

Then sum the rounded line subtotals.

Do not use floating-point arithmetic for money.

All VND totals exposed by the API must be exact integers, or serialized decimal strings if integer range safety requires it.

Example:

Product: Tomatoes

- Unit price: 32,000 VND/KG.
- Quantity: 5 KG.
- Line subtotal: 160,000 VND.

A price revision waiting for Admin approval must not affect the cart's public price.

If the published revision changes, GET Cart should reflect the new approved price and identify the change when sufficient previous comparison information exists.

Checkout confirmation must use an explicit quote; do not silently accept a changed total.

## 7. Shipping fee calculation

Module 7 carrier integration does not yet exist.

Introduce an injectable interface such as:

`ShippingQuoteProvider`

Provide a basic DEMO implementation.

Shipping fee policy:

- Calculate one shipping fee per Vendor group.
- Use a configurable fee amount or policy.
- Clearly identify the amount as a demo estimate.
- Do not claim an actual carrier has confirmed the amount.
- Do not automatically treat shipping as free.
- Do not hardcode rates throughout controllers/services.

Suggested configuration:

`DEMO_SHIPPING_FEE_PER_VENDOR_VND`

Quote totals:

- merchandiseSubtotalVnd
- shippingFeeVnd
- totalVnd

For multi-vendor checkout, sum the shipping fees of all Vendor groups.

Store the per-Vendor shipping fee breakdown.

The implementation should be replaceable by a real shipping provider later.

Do not integrate external carriers now.

## 8. Checkout Preview

Implement:

`POST /api/v1/checkout/preview`

Buyer selects which CartItems to purchase and provides recipient information.

Example request:

```
{
  "cartItemIds": ["uuid-1", "uuid-2"],
  "deliveryAddress": {
    "recipientName": "Nguyen Van A",
    "recipientPhone": "0900000000",
    "province": "Da Nang",
    "ward": "Hoa Cuong",
    "addressLine": "Demo delivery address",
    "deliveryNote": "Call Kaggri logistics before delivery"
  }
}
```

The actual DTO must use proper types and validation.

A legacy or optional district field may be supported, but must not always be required.

### Checkout processing

1. Authenticate Buyer.
2. Verify selected CartItems belong to Buyer.
3. Reject duplicate CartItem IDs.
4. Revalidate Product, price, MOQ and eligibility.
5. Read available inventory.
6. Classify items as IN_STOCK or PREORDER.
7. Reject selected items that are not purchasable.
8. Group items by checkout type.
9. Group items by Vendor within each checkout type.
10. Calculate shipping per Vendor group.
11. Calculate all totals.
12. Create immutable CheckoutQuote snapshots.
13. Return the quote information to Buyer.

When `cartItemIds` is omitted, define and document whether all CartItems are selected. The default must not silently skip invalid items.

### Mixed checkout

If the cart contains:

- Tomatoes from Vendor A — IN_STOCK.
- Vegetables from Vendor B — IN_STOCK.
- Ginger from Vendor A — PREORDER.

Return TWO independent checkout quotes:

- IN_STOCK quote containing Vendor A and Vendor B.
- PREORDER quote containing Vendor A.

Each quote will create its own ParentOrder in Module 5.

Do not combine them into one payment lifecycle.

This separation avoids forcing an IN_STOCK payment to wait for Vendor preorder confirmations.

## 9. CheckoutQuote contract

This is the critical handoff to Module 5.

Implement a persisted, immutable CheckoutQuote model or equivalent durable database representation.

Suggested fields:

### CheckoutQuote

- id
- buyerId
- checkoutType: IN_STOCK | PREORDER
- deliveryAddressSnapshot
- merchandiseSubtotalVnd
- shippingFeeVnd
- totalVnd
- expiresAt
- consumedAt, nullable
- createdAt
- pricingPolicyVersion or equivalent if required

### CheckoutQuoteItem

- id
- quoteId
- productId
- vendorId
- publishedRevisionId
- productNameSnapshot
- saleUnitSnapshot
- unitPriceVnd
- quantity
- minimumOrderQuantitySnapshot
- lineSubtotalVnd
- availabilityAtPreview

Store enough information to reproduce what Buyer confirmed.

Include a Vendor-level fee breakdown.

A separate CheckoutQuoteVendorGroup model is acceptable if it simplifies later Order creation.

The exact schema may be refined, but the following invariants are mandatory:

- Quote belongs to one Buyer.
- Quote has one checkout type.
- Quote may contain multiple Vendors.
- Each line has immutable price and quantity snapshots.
- Shipping fee is allocated by Vendor.
- Financial totals reconcile exactly.
- Quote expires after a configurable TTL.
- Quote does not reserve inventory.
- Quote cannot be edited by Buyer.
- Quote may be consumed at most once for normal Order creation.
- Repeated use is handled by Module 5 idempotency logic.

Default quote TTL:

15 minutes.

Module 5 must revalidate the quote at the moment of placing the Order.

A quote is a temporary offer, not a reservation or confirmed transaction.

## 10. CheckoutQuote integration contract

Provide Module 5 with a reusable service/API boundary that can:

- Read a CheckoutQuote by ID.
- Validate ownership and expiration.
- Retrieve immutable quote items.
- Retrieve shipping breakdown.
- Verify published revision and price.
- Revalidate Vendor eligibility.
- Revalidate order type classification.
- Atomically mark quote as consumed within Order creation.

Avoid allowing Module 5 to copy and maintain a separate pricing formula.

Order creation and quote consumption must support the same PostgreSQL transaction.

Document the public TypeScript contract for Module 5.

Do not implement Order entities in Module 4.

## 11. Suggested database models

Implement only necessary models such as:

- Cart
- CartItem
- CheckoutQuote
- CheckoutQuoteItem
- CheckoutQuoteVendorGroup, if appropriate

Requirements:

- UUID identifiers.
- Proper foreign keys and indexes.
- Unique Cart per Buyer.
- Unique Product per Cart.
- Decimal quantities.
- Exact money handling.
- Immutable quote snapshots.
- Safe migration history.
- Appropriate indexes for buyer ownership and expiration.

No Payment, Order or Settlement tables in this task.

## 12. REST APIs

Use `/api/v1`.

### Cart

`GET /cart`

View current cart with current Product data, pricing, availability and validation issues.

`POST /cart/items`

Add a Product with quantity.

`PATCH /cart/items/:itemId`

Update quantity.

`DELETE /cart/items/:itemId`

Remove item.

`DELETE /cart`

Clear current cart.

### Checkout

`POST /checkout/preview`

Create CheckoutQuote(s) for selected items.

`GET /checkout/quotes/:quoteId`

Read an owned quote and its expiration/consumption status.

Swagger must document:

- JWT authentication.
- Request DTO.
- Response DTO.
- Error cases.
- Quote grouping.
- Money fields.
- Quantity precision.
- Demo shipping fee.

Do not implement `/checkout/pay`, `/checkout/place-order`, or any public payment confirmation endpoint.

## 13. Security & authorization

Only BUYER may manage Cart and CheckoutQuote.

Enforce ownership at the service layer, not just RBAC.

Prevent:

- Buyer A accessing Buyer B's cart.
- Buyer accessing another user's quote.
- Vendor/Admin modifying Buyer carts.
- Arbitrary product or Vendor IDs bypassing eligibility.
- Client-controlled prices or shipping fees.
- Private Vendor contacts being exposed.
- Unauthorized access to delivery address snapshots.

Delivery address and recipient phone are private Buyer information.

Do not log full personal delivery information in application logs.

Use DTO strict validation.

Use existing global filters and response envelope.

## 14. Error handling

Support meaningful business errors:

- CART_ITEM_NOT_FOUND
- PRODUCT_NOT_AVAILABLE
- PRODUCT_PRICE_CHANGED
- INVALID_QUANTITY
- MINIMUM_ORDER_QUANTITY_NOT_MET
- PREORDER_NOT_SUPPORTED
- INSUFFICIENT_STOCK
- VENDOR_NOT_ELIGIBLE
- CHECKOUT_QUOTE_EXPIRED
- CHECKOUT_QUOTE_NOT_FOUND
- CHECKOUT_REVALIDATION_REQUIRED
- FORBIDDEN

Use appropriate HTTP statuses and actionable error information.

Do not silently remove items or change checkout type.

## 15. Tests

Use Vitest.

Cover at least:

1. Buyer creates/updates/removes CartItems.
2. Cart survives authentication sessions.
3. Duplicate add does not create duplicate rows.
4. Vendor cannot call Buyer Cart APIs.
5. Buyer cannot access another Buyer's records.
6. DRAFT or PENDING_REVIEW products cannot be purchased.
7. HIDDEN products are unavailable.
8. Vendor suspension invalidates cart eligibility.
9. KG fractional quantities are validated correctly.
10. BOX/BAG/BUNCH/PIECE require whole quantities.
11. MOQ is enforced.
12. Approved ProductRevision determines the actual price.
13. Unapproved price revision does not alter checkout price.
14. Changed approved price is reflected in a new quote.
15. Cart operations do not modify inventory reservations.
16. IN_STOCK classification considers requested quantity.
17. PREORDER classification works for insufficient stock.
18. Insufficient stock without preorder is rejected.
19. Multi-vendor grouping is correct.
20. Mixed carts produce separate IN_STOCK and PREORDER quotes.
21. Shipping fees are summed from Vendor groups.
22. Line totals reconcile with quote totals.
23. Expired quotes cannot be used as valid quotes.
24. Quote ownership is enforced.
25. Private Vendor fields are excluded.
26. Checkout does not create Order or Payment records.
27. Concurrent Cart updates cannot silently corrupt quantity.
28. Quote snapshots remain unchanged when prices later change.

Run Module 1–3 regression tests.

Add PostgreSQL E2E tests with an isolated test database.

## 16. Test environment and migration safety

The repository already has Neon databases for development/demo and automated E2E.

Inspect their configured purpose before running commands.

Do not confuse:

- Main database.
- Demo database.
- Automated test database.

Never execute destructive E2E cleanup on the main or demo database.

Generate new Prisma migrations and review SQL.

Do not modify previous migrations.

Do not apply production migrations automatically.

Use existing Node/npm versions and Prisma 7 conventions.

## 17. Non-goals

Do NOT implement:

- Order creation.
- Inventory reservation.
- Stock deduction.
- Vendor preorder confirmation.
- Payment processing.
- COD.
- Commission recognition.
- Vendor debt ledger.
- Settlement.
- Refund.
- Carrier API.
- Frontend UI.
- Docker.
- Redis.
- Microservices.

Do not create a second database architecture.

## 18. Acceptance scenario

Using appropriate demo/test fixtures:

1. Buyer logs in.
2. Buyer adds a published tomato product.
3. Buyer adds an out-of-stock ginger product that supports preorder.
4. Buyer optionally adds an IN_STOCK product from a second eligible Vendor.
5. Buyer updates quantities.
6. Backend validates prices, MOQ, stock and eligibility.
7. Buyer requests Checkout Preview.
8. Backend creates separate IN_STOCK and PREORDER quotes.
9. Quote totals and shipping fee breakdown are correct.
10. No Order exists as a result of preview.
11. No Payment exists.
12. reservedQuantity remains unchanged.
13. Another Buyer cannot access the quotes.

## 19. Completion requirements

Deliver:

- Module 4 working code.
- Prisma schema/migration.
- REST APIs and Swagger.
- Unit and PostgreSQL E2E tests.
- `docs/module-4.md`.
- Explicit checkout quote contract for Module 5.
- Required configuration additions to `.env.example`.

Run and report actual results for:

- Prisma validate.
- Typecheck.
- ESLint.
- Unit/regression tests.
- Build.
- E2E, when safely configured.

Provide the final technical report in Vietnamese.

Clearly distinguish implemented, tested, blocked and not implemented.

Do not silently introduce new business rules.

Do not push, merge or deploy without authorization.

**Implement Module 4 now.**

# 3. Prompt Module 5 — Order Management & Inventory Reservation

Module này phức tạp hơn Module 4 vì có nhiều trạng thái và phải bảo đảm dữ liệu đơn hàng, tồn kho và tài chính nhất quán.

Người phụ trách Module 5 cần đọc `docs/module-4.md`, đối chiếu schema/API thực tế và dùng đúng contract `CheckoutQuote`, không tự xây dựng một quy trình checkout khác.

# KAGGRI TRADE — MODULE 5: ORDER MANAGEMENT, MULTI-VENDOR ORDERS & INVENTORY RESERVATION

## ROLE & OBJECTIVE

You are a Senior Backend Engineer implementing Module 5 for Kaggri Trade.

Your task is to build the complete Order Management backend, including:

- Parent Orders.
- Vendor Orders.
- Order Items.
- Inventory reservations.
- IN_STOCK order processing.
- PREORDER Vendor confirmation.
- Order cancellation.
- Order expiration.
- Payment integration contracts.
- Financial snapshots for future commission, vendor payable and settlement.
- Authorization and order history.

Implement working code, database migrations, Swagger, tests and documentation.

This module must support a marketplace where **Buyers pay 100% before Vendors begin fulfillment**.

**Cash on Delivery (COD) is completely prohibited.**

Do not implement the Payment Simulator, real payment gateway, delivery carrier or full accounting ledger in this module.

## 1. Existing repository and dependencies

Work in the existing backend repository cloned or pulled by the developer.

Do not assume any absolute local filesystem path.

Technology:

- NestJS 11
- TypeScript strict
- Prisma ORM 7.10.1
- PostgreSQL on Neon
- JWT + RBAC
- Swagger
- Vitest
- npm

Existing modules:

- Module 1: Authentication & Users
- Module 2: Vendor Onboarding & Agreements
- Module 3: Products & Inventory
- Module 4: Cart & Checkout Preview

Before coding:

1. Inspect the current Git branches and working tree.
2. Pull the latest approved integration branch.
3. Inspect Prisma schema and migration history.
4. Read `docs/module-3.md` and `docs/module-4.md`.
5. Inspect `CheckoutQuote` and its read/revalidation services.
6. Inspect ProductInventory and its version/concurrency rules.
7. Inspect VendorEligibilityService.
8. Inspect existing authorization, errors and Swagger conventions.
9. Review available E2E fixtures.
10. Confirm the Module 4 CheckoutQuote contract is stable.

Create a feature branch such as:

`feature/order-management`

If Module 4 is not merged yet, explicitly coordinate with its developer and use a safe dependency branch. Do not independently invent an incompatible CheckoutQuote schema.

Do not overwrite other developers' changes.

Do not push, merge, deploy or apply migrations to the primary Neon database automatically.

## 2. Mandatory marketplace rules

Kaggri is an intermediary agricultural marketplace.

The Vendor is responsible for supplying the product.

Kaggri coordinates Orders, payments, delivery and settlement.

Buyers may purchase from multiple Vendors in one transaction group.

### Payment policy

All Orders are prepaid.

There is NO COD.

Do not create:

- COD payment methods.
- COD order states.
- Cash collection upon delivery.
- Buyer/Vendor APIs to manually mark an Order PAID.

### IN_STOCK rule

For sufficient available inventory:

1. Buyer confirms CheckoutQuote.
2. Backend creates Order.
3. Backend reserves physical inventory.
4. Buyer pays 100%.
5. Payment is confirmed by trusted Module 6 integration.
6. Only after confirmed payment may Vendor prepare and fulfill the Order.

Vendor does not need to confirm an ordinary IN_STOCK Order before payment.

### PREORDER rule

For insufficient inventory with preorder enabled:

1. Buyer confirms PREORDER CheckoutQuote.
2. Backend creates a preorder request.
3. Vendor must explicitly confirm availability of future supply.
4. If multiple Vendors exist, all must confirm.
5. Buyer is then allowed to pay 100%.
6. Payment is confirmed through Module 6.
7. Vendor prepares or sources the required stock.
8. Fulfillment begins.

Vendor confirmation is not equivalent to payment success or confirmed physical stock.

Do not start fulfillment before payment.

## 3. Order architecture

Support:

### ParentOrder

Represents a single checkout transaction group.

One ParentOrder belongs to one Buyer.

One ParentOrder contains one or more VendorOrders.

One ParentOrder has exactly one checkout type:

- IN_STOCK
- PREORDER

Do not mix IN_STOCK and PREORDER lines in the same ParentOrder.

### VendorOrder

Represents the portion of a ParentOrder fulfilled by one Vendor.

Each VendorOrder:

- Belongs to exactly one Vendor.
- Contains one or more OrderItems.
- Has independent fulfillment status.
- Has its own product subtotal.
- Has its own shipping fee allocation.
- Has an identifiable financial snapshot.
- Can be viewed only by the owning Vendor, authorized Admin or the Buyer through their ParentOrder.

### OrderItem

Represents a purchased product with an immutable commercial snapshot.

OrderItems must never recalculate historical prices using the current ProductRevision.

## 4. Example: Multi-vendor IN_STOCK purchase

Buyer purchases:

- 5 KG tomatoes from Vendor A.
- 10 KG vegetables from Vendor B.

The backend creates:

ParentOrder PO-001

- VendorOrder VO-001-A
  - 5 KG tomatoes.
- VendorOrder VO-001-B
  - 10 KG vegetables.

The backend reserves inventory for both items atomically.

ParentOrder becomes PENDING_PAYMENT.

Buyer must pay the full ParentOrder amount.

Only after the payment is confirmed may Vendor A and Vendor B begin fulfillment.

Each Vendor sees only their own VendorOrder.

Neither Vendor gets access to unrelated Vendor orders or private Buyer contact information.

## 5. Create Order from CheckoutQuote

Implement:

`POST /api/v1/orders`

Authenticated BUYER only.

Header:

`Idempotency-Key: <unique-key>`

Body:

```
{
  "checkoutQuoteId": "uuid"
}
```

Do not accept client-provided:

- Unit prices.
- Subtotals.
- Total amount.
- Shipping fee.
- Vendor IDs.
- Payment status.
- Commission amounts.

### Required processing steps

1. Authenticate Buyer.
2. Validate CheckoutQuote ownership.
3. Validate quote expiration.
4. Validate quote is not consumed by a different Order.
5. Validate all products still exist and are publicly sellable.
6. Revalidate published ProductRevision.
7. Revalidate current approved prices.
8. Revalidate MOQ and quantity precision.
9. Revalidate Vendor selling eligibility.
10. Revalidate product visibility and Category status.
11. Revalidate delivery and shipping quote rules.
12. Revalidate requested quantity and checkout type.
13. Create ParentOrder.
14. Create VendorOrders.
15. Create OrderItems with immutable snapshots.
16. Create inventory reservations for IN_STOCK.
17. Persist financial and shipping breakdowns.
18. Atomically consume CheckoutQuote.
19. Record initial order history.
20. Return Order details.

All related database operations must be transactionally consistent.

Do not create partially successful multi-vendor Orders.

If one required product becomes unavailable, reject the transaction and require a new Checkout Preview.

If a quote changes from IN_STOCK to PREORDER, or vice versa, do not silently switch types.

Return an actionable conflict response.

### Idempotency

Repeated identical requests must not create duplicate Orders.

Rules:

- Same Buyer + same idempotency key + same request → same result.
- Same key + different request → conflict.
- Consumed quote cannot create another ParentOrder.
- Concurrency-safe database constraints must enforce these properties.

After successful creation, remove only the successfully purchased CartItems if their current state still corresponds to the purchased selection.

Do not overwrite unrelated or concurrently modified CartItems.

## 6. IN_STOCK workflow

The required lifecycle is:

```
CHECKOUT_QUOTE
      ↓
CREATE_ORDER
      ↓
RESERVE_INVENTORY
      ↓
PENDING_PAYMENT
      ↓
MODULE_6_PAYMENT_SUCCESS
      ↓
PAID
      ↓
VENDOR_PREPARING
      ↓
READY_TO_SHIP
      ↓
MODULE_7_SHIPPING
```

### Reservation

Upon successful creation of an IN_STOCK Order:

`reservedQuantity += orderedQuantity`

Do not immediately subtract from `onHandQuantity`.

Example:

Before:

- onHand = 100 KG
- reserved = 20 KG
- available = 80 KG

Buyer purchases 30 KG.

After reservation:

- onHand = 100 KG
- reserved = 50 KG
- available = 50 KG

Reservation must be atomic.

Do not use a simple unprotected read-modify-write sequence.

Use PostgreSQL transactions with appropriate locking, conditional updates or optimistic concurrency.

For multiple ProductInventories, use stable lock ordering to reduce deadlocks.

If any product fails reservation, rollback the entire Order creation.

### Payment waiting period

Default payment window:

15 minutes.

Make the duration configurable.

While PENDING_PAYMENT:

- Inventory remains reserved.
- Vendor must not start fulfillment.
- Buyer can initiate payment through Module 6.
- Buyer can cancel according to policy.

If payment expires:

- Order becomes PAYMENT_EXPIRED.
- Reservation is released.
- Pending payment attempts become invalid.
- Vendor never starts fulfillment.

Repeated expiry processing must not release stock twice.

### Payment failure

A failed payment attempt does not automatically imply the Order is cancelled.

Buyer may retry before the payment deadline.

When the Order expires, release inventory and close the payment window.

Do not extend the payment deadline silently after an unsuccessful attempt.

## 7. PREORDER workflow

Required lifecycle:

```
PREORDER_CHECKOUT_QUOTE
          ↓
CREATE_PREORDER
          ↓
AWAITING_VENDOR_CONFIRMATION
          ↓
VENDOR_CONFIRMS_SUPPLY
          ↓
ALL_VENDORS_CONFIRMED
          ↓
READY_FOR_PAYMENT
          ↓
MODULE_6_PAYMENT_SUCCESS
          ↓
PAID
          ↓
VENDOR_PREPARES_SUPPLY
          ↓
ALLOCATE_REAL_INVENTORY
          ↓
READY_TO_SHIP
```

### Vendor confirmation

Provide explicit Vendor actions:

- CONFIRM
- REJECT

Vendor may only act on their own VendorOrder.

For confirmation, record:

- Confirming Vendor.
- Confirmed quantity.
- Estimated availability date.
- Confirmation timestamp.
- Optional note.

The confirmed quantity must satisfy the entire VendorOrder requirement.

Do not allow partial acceptance in MVP.

When rejecting:

- Reason is mandatory.
- Store decision history.
- Prevent illegal re-confirmation after rejection.

### Multi-vendor preorder

Use an all-or-nothing policy for MVP.

If a ParentOrder contains three VendorOrders:

- Vendor A confirms.
- Vendor B confirms.
- Vendor C confirms.

Then and only then does ParentOrder become READY_FOR_PAYMENT.

If any Vendor rejects:

- Cancel the entire PREORDER ParentOrder.
- Do not allow payment.
- Notify through API status; actual notification service is not required.
- Record the reason and decision history.

If any Vendor does not respond within the deadline:

- Expire the confirmation process.
- Cancel the ParentOrder.
- Do not charge the Buyer.

Default confirmation window:

24 hours, configurable.

### Preorder payment

When all Vendors confirm:

- Mark the ParentOrder READY_FOR_PAYMENT.
- Begin a configurable Buyer payment window, default 15 minutes.
- Allow Module 6 to initiate payment.

Do not begin the payment deadline while the order is still awaiting Vendor confirmation.

Module 5 must not automatically set PAID.

Only a trusted payment result from Module 6 can mark payment success.

### Preorder stock policy

When a preorder is first created:

- Do not reserve non-existent stock.
- Do not create virtual inventory.
- Do not make reservedQuantity exceed onHandQuantity.

Vendor confirmation is a supply commitment.

After payment:

- Vendor can replenish inventory through the existing Inventory API.
- Vendor can allocate actual available stock to the paid VendorOrder.
- Allocation must be atomic.
- Allocation must create real InventoryReservation records.
- The entire required quantity must be allocated before READY_TO_SHIP.

For the MVP, require full allocation of a VendorOrder rather than implementing partial allocation.

Do not let Vendor mark a preorder READY_TO_SHIP merely by changing an arbitrary status field.

## 8. Payment integration boundary

Module 6 is not yet implemented.

Module 5 must provide a clean internal contract for it.

Suggested methods:

- `getPayableOrder(orderId)`
- `markPaymentPending(orderId, paymentAttemptId)`
- `applyPaymentSucceeded(orderId, paymentReference, amountVnd)`
- `applyPaymentFailed(orderId, paymentReference)`
- `applyPaymentExpired(orderId, paymentReference)`
- `getPaymentDeadline(orderId)`
- `getRefundRequiredOrder(orderId)`

Names may be adapted to the existing architecture.

### Security

Payment-success transitions must be callable only from trusted backend services.

Do not expose endpoints such as:

`POST /orders/:id/mark-paid`

to Buyer or Vendor.

Do not create a public mock-payment-success endpoint in Module 5.

### Validation

Before accepting a payment success event:

- Verify Order exists.
- Verify payment reference/idempotency.
- Verify expected payment amount.
- Verify Order is currently payable.
- Verify payment deadline and reservation state.
- Reject illegal state transitions.
- Handle duplicate payment callbacks safely.

For IN_STOCK:

- Payment allowed only while valid PENDING_PAYMENT with valid reservation.

For PREORDER:

- Payment allowed only after all required Vendors confirm and ParentOrder becomes READY_FOR_PAYMENT or equivalent payable state.

If a payment-success notification arrives after Order expiration or cancellation, do not reactivate the Order.

Return a structured reconciliation result so Module 6 can recognize that funds may need reversal or refund.

Do not silently discard a genuinely successful external payment event.

### Race conditions

Payment success and expiry worker may execute concurrently.

Only one valid state transition may win.

Use database transactions and atomic conditions.

Financial state and reservation state must remain consistent.

## 9. Order state machines

Define separate state machines for:

1. ParentOrder fulfillment lifecycle.
2. VendorOrder fulfillment lifecycle.
3. Order payment lifecycle.
4. InventoryReservation lifecycle.

Do not combine everything into a single generic status.

Suggested ParentOrder statuses:

- AWAITING_VENDOR_CONFIRMATION
- READY_FOR_PAYMENT
- PENDING_PAYMENT
- PAID
- PROCESSING
- READY_TO_SHIP
- SHIPPED
- DELIVERED
- COMPLETED
- CANCELLED
- PAYMENT_EXPIRED
- CONFIRMATION_EXPIRED

Suggested VendorOrder statuses:

- AWAITING_CONFIRMATION
- CONFIRMED
- PENDING_PAYMENT
- PAID
- PREPARING
- READY_TO_SHIP
- SHIPPED
- DELIVERED
- COMPLETED
- CANCELLED

Suggested payment states:

- NOT_REQUESTED
- PENDING
- SUCCEEDED
- FAILED
- EXPIRED
- REFUND_REQUIRED
- REFUND_PENDING
- REFUNDED

Payment states must not be mutable directly by Vendor APIs.

Suggested reservation states:

- ACTIVE
- RELEASED
- CONSUMED

These are design suggestions, not a requirement to implement every future delivery transition immediately.

The Module 5 implementation must fully support transitions up through READY_TO_SHIP.

SHIPPED, DELIVERED and COMPLETED will be fully driven by Modules 7 and 8.

Prepare extensible internal contracts but do not invent fake carrier events.

ParentOrder status should be derived or updated consistently from its VendorOrders and trusted payment state.

All status transitions must pass through services with business validation.

Do not provide a generic unrestricted PATCH status endpoint.

## 10. Order cancellation

### Buyer cancellation

Allow cancellation when:

- IN_STOCK Order is still waiting for payment.
- PREORDER is waiting for Vendor confirmation.
- PREORDER is confirmed but not yet paid.

When cancelling:

- Record actor, reason and timestamp.
- Transition the Order atomically.
- Release active reservations when applicable.
- Prevent new payments.
- Preserve order history.

### Vendor rejection

Vendor REJECT is allowed only for a preorder awaiting confirmation.

A Vendor cannot arbitrarily reject a paid IN_STOCK Order.

### Paid Order cancellation

Once paid, cancellation becomes a financial operation.

For MVP:

- Buyer cannot directly force cancellation and automatic refund of a paid Order.
- Authorized Admin may cancel an eligible paid, not-yet-shipped Order with a reason.
- Preserve the payment record.
- Mark the required refund obligation.
- Release inventory reservations when the business cancellation is valid.
- Do not mark money as REFUNDED without actual refund execution or recorded simulated refund.
- Preserve financial audit data.

The detailed dispute/refund workflow belongs to Module 8.

No automatic cancellation after shipment without additional workflow rules.

## 11. Inventory reservation consistency

Implement InventoryReservation.

Each reservation references:

- OrderItem.
- Product.
- Quantity.
- Current reservation state.
- Creation time.
- Release/consumption timestamps where applicable.

### IN_STOCK

Reserve immediately on Order creation.

### PREORDER

Reserve only when actual stock is allocated after payment.

### Release

Release when:

- Unpaid IN_STOCK Order is cancelled.
- Payment window expires.
- A qualifying paid Order is cancelled and inventory should be restored to availability.

### Consumption

Actual stock consumption will be connected to Module 7 fulfillment or shipment lifecycle.

Design an internal operation to consume a reservation later, but do not fabricate shipment events in this module.

Invariant:

`0 <= reservedQuantity <= onHandQuantity`

Avoid double-release, double-allocation and double-consumption.

Historical reservations must remain available for audit.

Use transactional operations.

## 12. Financial model — mandatory future compatibility

Kaggri is a marketplace intermediary.

It receives payments from Buyers and later settles the appropriate funds with Vendors.

The system needs to distinguish:

1. Money collected from Buyer.
2. Merchandise value attributable to each Vendor.
3. Shipping fee.
4. Kaggri commission.
5. Vendor payable.
6. Refunded or withheld amounts.
7. Money already settled with Vendors.

### IMPORTANT

**Buyer payment does not mean Vendor settlement has occurred.**

Also:

**Buyer payment does not automatically mean Kaggri commission has been earned or the Order has been completed.**

Module 5 must preserve accurate commercial snapshots so Modules 6, 8 and 9 can implement the financial lifecycle later.

## 12.1. Financial snapshot per VendorOrder

Store sufficient information to determine:

- VendorOrder merchandiseSubtotalVnd.
- VendorOrder shippingFeeVnd.
- VendorOrder totalVnd.
- ParentOrder merchandiseSubtotalVnd.
- ParentOrder shippingFeeVnd.
- ParentOrder totalVnd.
- Commission calculation base.
- Applied commission policy identifier/version.
- Applied commission rate when an approved policy is configured.
- Any explicitly configured fee/tax policy references.

Do not assume a commission rate of 5% unless the configured business policy explicitly says so.

Use exact VND values.

Commission policy should be configurable and the applicable policy/version must be frozen with the Order.

Do not silently invent tax or payment processing fees.

Do not charge tax as a separate amount unless the tax policy has been explicitly defined.

### Example

Buyer purchases merchandise:

1,000,000 VND.

Demo shipping:

30,000 VND.

Buyer pays:

1,030,000 VND.

If the approved commission policy is 5% of merchandise subtotal:

- Commission basis: 1,000,000 VND.
- Potential Kaggri commission: 50,000 VND.
- Vendor merchandise payable before other adjustments: 950,000 VND.
- Shipping amount: 30,000 VND allocated separately.

This is an illustration only.

Do not treat shipping fees as Vendor revenue or commission basis without a configured business policy.

## 12.2. Payment lifecycle and vendor debt

Future financial stages:

**Order created, not paid:**

- No Buyer payment received.
- No collected funds.
- No settled Vendor payable.
- Preserve quoted/order financial snapshot.

**Buyer payment succeeds:**

- Module 6 records payment.
- System can identify provisional funds attributable to each VendorOrder.
- Funds remain pending fulfillment/settlement.
- Do not mark Vendor as paid.

**Order completed:**

- Module 9 calculates commission and determines Vendor settlement eligibility.
- Any unresolved dispute/hold can block settlement.

**Settlement executed:**

- Module 9 records payment to Vendor.
- Remaining payable is reduced.
- Transaction history is preserved.

**Refund:**

- Module 8 decides refund outcome.
- Module 6 executes or simulates refund.
- Module 9 adjusts the relevant payable/commission obligations.

Full debt accounting is outside Module 5, but the Order financial snapshots must support this lifecycle without requiring historical price recalculation.

## 12.3. Financial integration events

Prepare documented internal events or an explicit application-service contract:

- ORDER_CREATED
- ORDER_PAYMENT_PENDING
- ORDER_PAID
- ORDER_PAYMENT_EXPIRED
- ORDER_CANCELLED
- ORDER_REFUND_REQUIRED
- VENDOR_ORDER_READY_TO_SHIP

Future integrations may also use:

- ORDER_DELIVERED
- ORDER_COMPLETED
- SETTLEMENT_ELIGIBLE

Do not fake future events.

Where reliable delivery to future financial modules is required, prefer a transactional outbox or another durable database-backed integration approach.

Do not publish a non-durable event before the database transaction commits and assume that financial state has been processed.

For Module 5, clearly document which events are implemented and which are only reserved for future integration.

Do not implement a complete generic message broker.

## 13. Order database models

Inspect the existing Prisma schema first.

Suggested additions:

### ParentOrder

- id
- orderNumber
- buyerId
- checkoutQuoteId
- checkoutType
- status
- paymentStatus
- merchandiseSubtotalVnd
- shippingFeeVnd
- totalVnd
- deliveryAddressSnapshot
- paymentExpiresAt
- confirmationExpiresAt
- createdAt
- updatedAt

### VendorOrder

- id
- parentOrderId
- vendorId
- status
- merchandiseSubtotalVnd
- shippingFeeVnd
- totalVnd
- confirmedAt
- estimatedReadyAt
- createdAt
- updatedAt

### OrderItem

- id
- vendorOrderId
- productId
- publishedRevisionId
- productNameSnapshot
- saleUnitSnapshot
- unitPriceVnd
- quantity
- lineSubtotalVnd

### InventoryReservation

- id
- orderItemId
- productId
- quantity
- status
- expiresAt
- releasedAt
- consumedAt
- createdAt

### OrderStatusHistory

- id
- parentOrderId
- vendorOrderId, nullable
- actorUserId, nullable
- actorType
- previousStatus
- newStatus
- reason
- createdAt

### OrderIdempotencyRecord

- id
- buyerId
- idempotencyKey
- requestHash
- parentOrderId
- createdAt

### VendorOrderFinancialSnapshot

Optional separate model if this provides a clearer schema.

May instead be implemented as immutable fields of VendorOrder.

Store:

- Merchandise subtotal.
- Allocated shipping.
- Total payable by Buyer for this Vendor group.
- Commission policy reference/version.
- Commission rate snapshot, when configured.
- Commission calculation base.

Do not store redundant mutable financial totals without consistency constraints.

### Requirements

- UUID identifiers.
- Foreign keys.
- Proper indexes.
- Unique order numbers.
- Unique idempotency constraints.
- Exact financial amounts.
- Decimal quantities.
- Immutable OrderItem snapshots.
- No hard delete of Orders.
- Atomic state transitions.
- Auditable cancellation and confirmation.
- Safe migrations.

Document financial reconciliation invariants:

`ParentOrder merchandise subtotal = sum(VendorOrder merchandise subtotals)`

`ParentOrder shipping fee = sum(VendorOrder shipping fees)`

`ParentOrder total = merchandise subtotal + shipping fee + explicitly configured additional charges`

Do not add undocumented charges.

## 14. REST API — Buyer

All endpoints use `/api/v1`.

### POST /orders

Create ParentOrder from CheckoutQuote.

Require Idempotency-Key.

### GET /orders

List current Buyer's ParentOrders.

Support pagination, checkout type, status and date filters.

### GET /orders/:orderId

Return ParentOrder detail:

- Order number.
- Checkout type.
- Payment status.
- Vendor Orders.
- OrderItems.
- Price snapshot.
- Shipping fee.
- Total amount.
- Cancellation/confirmation/payment deadlines.
- Allowed next actions.

### POST /orders/:orderId/cancel

Cancel when permitted.

Require appropriate reason where necessary.

### GET /orders/:orderId/history

Return status history visible to Buyer.

Do not expose internal notes that are not intended for Buyers.

## 15. REST API — Vendor

### GET /vendor/orders

List the current Vendor's VendorOrders.

### GET /vendor/orders/:vendorOrderId

Return VendorOrder detail, excluding private Buyer information.

### POST /vendor/orders/:vendorOrderId/confirm

Confirm preorder supply.

Require valid estimated availability information.

### POST /vendor/orders/:vendorOrderId/reject

Reject preorder.

Require reason.

### POST /vendor/orders/:vendorOrderId/allocate-stock

Allocate actual stock to an already paid preorder.

### POST /vendor/orders/:vendorOrderId/prepare

Begin preparation.

Only when the Order is paid.

### POST /vendor/orders/:vendorOrderId/ready-to-ship

Mark VendorOrder ready for pickup/shipping.

Require appropriate inventory allocation and paid state.

Do not allow Vendor to mark:

- PAID.
- REFUNDED.
- SETTLED.
- COMPLETED.

through arbitrary status mutation.

## 16. REST API — Admin

### GET /admin/orders

List ParentOrders with filtering and pagination.

### GET /admin/orders/:orderId

View complete order detail.

### GET /admin/orders/:orderId/history

Inspect status and decision history.

### POST /admin/orders/:orderId/cancel

Cancel an eligible Order with audit reasoning.

For paid Orders, preserve refund obligations and do not pretend payment has already been reversed.

Do not expose unrestricted order/payment status mutation.

## 17. Privacy and separation of marketplace parties

Kaggri must protect Buyer and Vendor contact information.

### Buyer-facing response

May include:

- Kaggri-managed Vendor display name.
- Order status.
- Product information.
- Purchased quantities and prices.
- Public Vendor business information.

Must not include private Vendor contact details or documents.

### Vendor-facing response

May include:

- VendorOrder reference.
- Products and quantities.
- Preparation instructions.
- Order fulfillment status.
- Destination region necessary for operational planning.

Must not automatically include:

- Buyer email.
- Buyer phone.
- Full recipient address.
- Buyer identity documents.
- Other Vendors' Orders.
- Other Vendors' settlement information.

Admin and future carrier integrations can access necessary shipping information through authorized interfaces.

Do not claim complete anonymity in real-world logistics.

Enforce object ownership in services, not only controller guards.

## 18. Expiry and background processing

Implement restart-safe processing for:

1. IN_STOCK unpaid Order expiration.
2. PREORDER Vendor confirmation deadline.
3. PREORDER payment deadline after all Vendors confirm.

Requirements:

- Store deadlines in PostgreSQL.
- Use UTC timestamps.
- Idempotent processing.
- Prevent duplicate reservation release.
- Do not depend on in-memory timers alone.
- Work correctly after process restart.
- Support manual execution for testing.
- Use a lightweight scheduler or database-driven command.
- Avoid Redis and external queue infrastructure for MVP.

Expiry and payment events must use compatible state-transition locking.

If an Order is already PAID, an expiry worker must not cancel it.

If an Order is already CANCELLED, a late confirmation must not reopen it.

## 19. Errors

Provide explicit errors including:

- ORDER_NOT_FOUND
- ORDER_ALREADY_CREATED
- ORDER_CREATION_CONFLICT
- INVALID_CHECKOUT_QUOTE
- CHECKOUT_QUOTE_EXPIRED
- CHECKOUT_REVALIDATION_REQUIRED
- PRICE_CHANGED
- INSUFFICIENT_STOCK
- PREORDER_NOT_SUPPORTED
- VENDOR_CONFIRMATION_REQUIRED
- VENDOR_CONFIRMATION_EXPIRED
- PREORDER_REJECTED
- PAYMENT_NOT_ALLOWED
- PAYMENT_AMOUNT_MISMATCH
- PAYMENT_EXPIRED
- INVALID_ORDER_TRANSITION
- ORDER_NOT_CANCELLABLE
- INVENTORY_RESERVATION_CONFLICT
- VENDOR_NOT_ELIGIBLE
- FORBIDDEN

Reuse existing response envelope, validation and global exception handling.

## 20. Mandatory tests

Implement Vitest unit/integration tests and PostgreSQL E2E tests.

### Order creation

1. Buyer creates IN_STOCK Order from valid quote.
2. Invalid/expired quote is rejected.
3. Quote of another Buyer is rejected.
4. Duplicate request does not create another Order.
5. Multi-Vendor Order creates correct VendorOrders.
6. OrderItems preserve approved price snapshots.
7. Price change requires revalidation.
8. Insufficient stock causes atomic rollback.
9. IN_STOCK is not silently converted to PREORDER.
10. PREORDER is not silently converted to IN_STOCK.

### Inventory reservation

11. IN_STOCK creates correct reservations.
12. Reserved quantity is adjusted atomically.
13. Concurrent Buyers cannot oversell.
14. Failed multi-item reservation rolls back all items.
15. Cancellation releases reservations.
16. Expiry releases reservations.
17. Repeated release does not change stock twice.
18. Vendor cannot manipulate reservations directly.

### Payment ordering

19. Newly created IN_STOCK Order is not PAID.
20. Vendor cannot prepare IN_STOCK before payment.
21. Trusted payment success makes the Order eligible for fulfillment.
22. Buyer/Vendor cannot manually mark PAID.
23. Payment failure allows retry within the valid deadline.
24. Payment expiry releases IN_STOCK reservation.
25. Late payment does not reactivate an expired Order.
26. Concurrent payment/expiry processing remains consistent.
27. No COD logic exists.

### Preorder

28. Preorder is created without virtual reservation.
29. Vendor can confirm only its own VendorOrder.
30. Vendor rejection requires reason.
31. One rejected Vendor cancels entire preorder ParentOrder.
32. All Vendors must confirm before payment.
33. PREORDER cannot be paid before confirmation.
34. Confirmation deadline is enforced.
35. Payment deadline starts only after all Vendors confirm.
36. Vendor cannot start fulfillment before payment.
37. Paid preorder can allocate real stock.
38. Allocation cannot exceed available stock.
39. READY_TO_SHIP requires sufficient allocated stock.
40. Concurrent confirmation/rejection/expiry is safe.

### Finance consistency

41. VendorOrder subtotals reconcile to ParentOrder subtotal.
42. Shipping fee allocation reconciles.
43. Historical Order totals do not change after Product price updates.
44. Commission policy reference is preserved when configured.
45. Buyer payment does not mark Vendor as SETTLED.
46. Cancellation of paid Order records refund obligation, not fake refund completion.
47. Repeated payment notification does not duplicate financial state changes.
48. No Buyer API can change commission or Vendor payable.

### Authorization

49. Buyer sees only own Orders.
50. Vendor sees only own VendorOrders.
51. Admin can view authorized order details.
52. Vendor does not see unrelated Buyer contact data.
53. Vendor cannot confirm another Vendor's preorder.
54. Buyer cannot call Admin APIs.

### Regression

55. Module 1 authentication remains valid.
56. Module 2 Vendor eligibility remains valid.
57. Module 3 ProductRevision and inventory remain valid.
58. Module 4 CheckoutQuote contract remains valid.

Add meaningful E2E scenarios instead of mocking all business logic.

Use a dedicated PostgreSQL test database.

Do not run destructive tests on the primary or shared demo database.

## 21. Scope exclusions

Do not implement:

- Real payment gateway.
- Full payment simulator.
- Cash on Delivery.
- Actual money transfer.
- Payment provider webhook verification.
- Carrier integration.
- Shipment tracking.
- Delivery confirmation.
- Full refund execution.
- Dispute handling.
- Full Vendor debt ledger.
- Settlement payouts.
- Commission accounting journal.
- Tax invoicing.
- Frontend.
- Redis.
- Docker.
- Microservices.

Prepare extension points for Modules 6–9 without preemptively building them.

## 22. Acceptance scenarios

### Scenario A — IN_STOCK, multiple Vendors

1. Buyer creates CheckoutQuote with products from two Vendors.
2. Buyer submits Order.
3. Backend creates one ParentOrder and two VendorOrders.
4. Inventory reservations are created atomically.
5. Order becomes PENDING_PAYMENT.
6. Vendors cannot prepare the goods yet.
7. Trusted test invocation of Payment integration contract reports successful payment.
8. Order becomes PAID.
9. Both Vendors can prepare their own Orders.
10. Historical financial snapshots remain unchanged.

### Scenario B — PREORDER

1. Buyer requests more than currently available stock.
2. Product supports preorder.
3. Module 4 generates a PREORDER quote.
4. Module 5 creates AWAITING_VENDOR_CONFIRMATION.
5. No stock is reserved.
6. Each Vendor confirms supply.
7. ParentOrder becomes READY_FOR_PAYMENT.
8. Trusted Payment integration reports success.
9. Order becomes PAID.
10. Vendor replenishes inventory and allocates real stock.
11. Vendor can mark READY_TO_SHIP.

If any Vendor rejects before payment:

- Cancel the preorder.
- Do not charge the Buyer.
- Do not create a refund transaction.

### Scenario C — Payment expiry

1. Buyer creates IN_STOCK Order.
2. Inventory is reserved.
3. Buyer does not pay.
4. Payment window expires.
5. Order becomes PAYMENT_EXPIRED.
6. Reservation is released exactly once.
7. Vendor cannot prepare the expired Order.

### Scenario D — Financial handoff

1. Buyer creates and pays an Order through the trusted integration contract.
2. ParentOrder and VendorOrders retain exact money snapshots.
3. Payment state becomes SUCCEEDED.
4. Vendor settlement is NOT marked as completed.
5. The data is sufficient for Module 9 to calculate Vendor payables and commissions after fulfillment.

## 23. Completion deliverables

Provide:

- Order Management module.
- Prisma models and migration SQL.
- ParentOrder/VendorOrder architecture.
- InventoryReservation service.
- IN_STOCK workflow.
- PREORDER workflow.
- Cancellation and expiration.
- Trusted Payment integration interface.
- Financial snapshot and future settlement contract.
- Swagger documentation.
- Unit/E2E tests.
- `docs/module-5.md`.
- Environment configuration updates.
- Manual test instructions.

Validate:

- Prisma schema.
- Migration safety.
- TypeScript strict.
- ESLint.
- Unit tests.
- E2E tests where safe.
- Production build.
- Existing regression tests.

Do not claim E2E succeeded if it did not run.

Provide a final report in Vietnamese with:

1. Implemented APIs.
2. Database models.
3. State machine.
4. Payment-related transitions.
5. Inventory consistency.
6. Preorder confirmation.
7. Financial snapshot and settlement integration.
8. Tests and actual outcomes.
9. Remaining limitations.
10. Git branch and commit state.

Do not push, merge, deploy or modify the primary database without authorization.

**Implement Module 5 now.**

## 4. Hướng dẫn phân công cho hai người

| Người        | Công việc chính                                                              | Bàn giao                                                                 |
| ------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A — Module 4 | Giỏ hàng, tính giá, phí ship demo, checkout preview, quote snapshot          | API Swagger, migration, `docs/module-4.md`, CheckoutQuote contract       |
| B — Module 5 | Tạo đơn nhiều Vendor, giữ hàng, preorder, hủy đơn, expiry, dữ liệu tài chính | API Swagger, migration, `docs/module-5.md`, Payment integration contract |

### Trình tự tích hợp Git

1. Module 3 đã merge vào `dev`. Fetch/pull và xác nhận integration branch có đủ Module 1–3 trước khi tạo nhánh mới.
2. Người A tạo `feature/cart-checkout`, code Module 4.
3. Người B đọc đặc tả và chuẩn bị state machine, test cases; thống nhất CheckoutQuote contract với A.
4. Khi Module 4 ổn định, người B triển khai Module 5 trên branch chứa Module 4.
5. Merge lần lượt Module 4 rồi Module 5 vào `dev`, chạy lại E2E tích hợp.

## 5. Những gì cần yêu cầu hai người chứng minh khi nghiệm thu

| Kịch bản                             | Module 4                    | Module 5                                                                 |
| ------------------------------------ | --------------------------- | ------------------------------------------------------------------------ |
| Buyer thêm hàng vào giỏ              | Giỏ cập nhật                | Không ảnh hưởng                                                          |
| Buyer chọn hai Vendor                | Nhóm và báo giá             | Tạo hai VendorOrders                                                     |
| Sản phẩm đổi giá trước đặt hàng      | Quote phản ánh giá đã duyệt | Quote cũ bị từ chối nếu không còn hợp lệ                                 |
| Hai Buyer cùng mua hàng tồn kho thấp | Không giữ hàng              | Chống overselling bằng transaction                                       |
| IN_STOCK chưa thanh toán             | Quote bình thường           | Giữ hàng, không cho Vendor chuẩn bị                                      |
| IN_STOCK đã thanh toán               | Không xử lý                 | Cho Vendor chuẩn bị                                                      |
| PREORDER chưa được xác nhận          | Quote preorder              | Không cho thanh toán                                                     |
| PREORDER tất cả Vendor xác nhận      | Không xử lý                 | Cho Buyer chuyển sang thanh toán                                         |
| Vendor từ chối preorder              | Không xử lý                 | Hủy preorder trước thu tiền                                              |
| Thanh toán hết hạn                   | Không xử lý                 | Giải phóng hàng đã giữ                                                   |
| Buyer đã trả tiền                    | Không ghi nhận              | Lưu trạng thái qua trusted payment contract, chưa đánh dấu đã trả Vendor |
| Đơn đã giao và đủ điều kiện đối soát | Không xử lý                 | Cung cấp dữ liệu, Module 7/9 xử lý hoàn tất và công nợ                   |

Chốt kiến trúc: Module 4 và 5 phải chuẩn bị đúng dữ liệu cho Module 6 và 9, nhưng không nên triển khai thanh toán và công nợ một cách nửa vời ngay trong Order Management. Sau hai module này, bước tiếp theo là Module 6 — Payments, nơi cần làm rõ giao dịch thanh toán, tiền đã thu, hoàn tiền, idempotency và dữ liệu đầu vào cho sổ công nợ Vendor.

## 6. Ghi chú tích hợp và các tham số cần cấu hình

Phần này làm rõ cách đọc đặc tả nguồn, không mở rộng sang triển khai Module 6–9.

### 6.1. Ranh giới từng module

| Phần | Chịu trách nhiệm | Không được thực hiện trong phần này |
|---|---|---|
| Module 4 | Cart, kiểm tra khả năng mua, phí vận chuyển demo, CheckoutQuote bất biến | Tạo đơn, giữ/trừ stock, thu tiền, xác nhận preorder |
| Module 5 | ParentOrder/VendorOrder, snapshot, reservation, xác nhận preorder, hủy/hết hạn, hợp đồng tích hợp thanh toán | Gateway hoặc simulator hoàn chỉnh, webhook public xác nhận tiền, thực thi hoàn tiền/công nợ |
| Module 6 | Tích hợp thanh toán và kết quả thanh toán tin cậy | Không coi thanh toán Buyer là đã trả Vendor |
| Module 7/8 | Giao nhận, xác nhận hoàn tất và quy trình sau bán theo phân công nguồn | Không giả lập sự kiện giao hàng để đi tắt trong Module 5 |
| Module 9 | Hoa hồng, đối soát, công nợ và thanh toán cho Vendor | Không tự SETTLED khi Buyer vừa thanh toán |

Module 5 hoàn thành tới READY_TO_SHIP qua trusted integration contract có kiểm thử. Chưa có Module 6 thì kiểm tra chuyển trạng thái PAID bằng test/backend contract nội bộ; không tạo API Buyer/Vendor tự đánh dấu đã trả tiền.

### 6.2. Tham số và quyết định cần ghi rõ

| Nội dung | Theo đặc tả này |
|---|---|
| Quote TTL | Mặc định 15 phút, cấu hình được |
| Thời hạn thanh toán IN_STOCK | Mặc định 15 phút từ lúc đơn được tạo thành công |
| Thời hạn Vendor xác nhận PREORDER | Mặc định 24 giờ, cấu hình được |
| Thời hạn thanh toán PREORDER | Mặc định 15 phút, chỉ bắt đầu sau khi tất cả Vendor xác nhận |
| Phí vận chuyển demo | Dùng DEMO_SHIPPING_FEE_PER_VENDOR_VND hoặc provider tương đương; chưa chốt con số mặc định trong yêu cầu này |
| Hoa hồng | Phải có policy/version được cấu hình nếu áp dụng; ví dụ 5% trong prompt chỉ để minh họa |
| Thuế/phí bổ sung | Chưa được định nghĩa; không tự thêm vào tổng tiền |
| Không truyền cartItemIds | Người triển khai phải chọn và ghi rõ contract; không âm thầm bỏ qua dòng không hợp lệ |
| Kích thước cart/quote và pagination | Cần giới hạn an toàn, ghi trong DTO/Swagger/tài liệu khi triển khai |
| Thiếu cấu hình chính sách thương mại cần thiết | Báo rõ cấu hình còn thiếu; không biến thành miễn phí ship hoặc áp tỷ lệ hoa hồng tự đoán |

Giá, MOQ và khả năng mua phải do backend lấy từ dữ liệu hiện hành. Không dùng nhãn IN_STOCK chung của catalog thay cho phép so sánh requested quantity.

Nếu cùng Vendor có cả IN_STOCK và PREORDER, hai quote/ParentOrder độc lập được tạo; breakdown ship gắn với Vendor group **trong từng quote**, không gộp mơ hồ giữa hai vòng đời thanh toán.

### 6.3. Contract Module 4 → Module 5 cần được bàn giao cụ thể

- Kiểu TypeScript, cách serialize Decimal/money, mã checkoutType và mã lỗi.
- Các model/quan hệ Quote, Item và Vendor group thực tế đã được migrate.
- CartItem ID và thông tin phiên bản hoặc dấu vết tương đương để Module 5 chỉ gỡ đúng lựa chọn đã mua; không xóa dòng Buyer vừa thay đổi đồng thời.
- Cách đọc/revalidate quote bằng transaction client do Module 5 cung cấp.
- Cách consume quote nguyên tử cùng tạo đơn, idempotency record và reservation.
- Snapshot giá, đơn vị, MOQ, địa chỉ, phí ship và phiên bản chính sách dùng để đối chiếu.
- Quy tắc giá/revision hoặc checkoutType đã thay đổi: trả conflict, yêu cầu preview mới; không tự chấp nhận tổng tiền mới.
- Bộ test integration chứng minh Module 5 dùng contract thật của Module 4, không tạo một công thức pricing thứ hai.

Với retry của request đã tạo đơn thành công, phải ưu tiên trả kết quả idempotent đã lưu cho cùng Buyer/key/request, kể cả khi quote sau đó đã hết hạn. Điều kiện hết hạn áp dụng để tạo đơn mới; không được làm retry hợp lệ biến thành tạo đơn khác hoặc lỗi không nhất quán.

### 6.4. Nhất quán tồn kho và tiền

- Đồng bộ quy tắc version/locking với ProductInventory hiện có. Các thao tác reservation/consume/release cần phối hợp với cập nhật stock của Module 3, không vận hành như hai hệ thống tồn kho độc lập.
- Khi reserve: tăng reserved, giữ nguyên onHand. Khi release: giảm reserved đúng một lần. Khi consume theo sự kiện fulfillment tin cậy sau này: giảm cả onHand và reserved theo quantity đúng một lần, trong cùng transaction.
- Chỉ tạo reservation cho hàng thực. PREORDER không tạo hàng ảo; sau thanh toán mới phân bổ đủ lượng thực cho VendorOrder.
- Giữ invariant `0 <= reservedQuantity <= onHandQuantity`, và không để nhiều reservation ACTIVE cùng sử dụng vượt phần hàng khả dụng.
- Dùng Decimal cho số lượng và phép tính tiền; làm tròn HALF_UP từng dòng rồi cộng. Chọn kiểu lưu tổng tiền đủ rộng, không mặc định mọi đơn nhiều dòng đều nằm trong Int32.
- Snapshot thương mại bất biến; payment/fulfillment/refund obligation là các trạng thái riêng có audit, không sửa lại giá lịch sử để xử lý hoàn tiền.
- Payment attempt thất bại không tự hủy quyền thử lại của Order còn trong hạn. Payment success/expiry/cancel dùng khóa và điều kiện chuyển trạng thái tương thích.
- Payment success đến muộn phải có kết quả reconciliation để Module 6 xử lý tiền đã thu; không mở lại đơn đã hủy/hết hạn hoặc bỏ qua tiền thực nhận.

### 6.5. Quy trình môi trường và Git

- Backend repository: https://github.com/HongTrang277/Kaggri-Trade-Be.git.
- Bắt đầu Module 4 từ dev mới nhất; Module 5 phải dựa trên branch đã có contract Module 4 ổn định.
- Tên nhánh đề xuất: feature/cart-checkout và feature/order-management.
- Không tạo frontend trong hai task backend này; repo frontend đã được tách riêng.
- kaggri_dev_demo là database dùng chung để dựng UI; kaggri_test là database automated E2E có cleanup. Không chạy cleanup/reset demo hoặc database chính.
- Tạo migration mới, không sửa migration Module 1–3. Chỉ áp dụng vào database được phép.
- Node hiện yêu cầu >=22.22; dùng package-lock và phiên bản Prisma thực tế trong repo.
- .env.demo, mật khẩu, JWT secret, connection string và binary upload không đưa vào commit hoặc prompt công khai.
- Chạy kiểm tra và báo kết quả thật; nếu chưa cấu hình được TEST_DATABASE_URL thì ghi E2E NOT RUN, không báo PASS.
- Không tự push/merge/deploy hoặc áp dụng migration database chính nếu chưa được giao quyền cho hành động đó.

### 6.6. Những chỉnh sửa biên tập so với file nguồn

1. Bổ sung bối cảnh hiện tại: Module 3 đã merge vào dev, Module 4/5 chưa triển khai.
2. Sửa tên tham chiếu ProductService thành ProductsService theo code hiện có.
3. Khôi phục tham số đường dẫn bị thiếu: :orderId cho Buyer/Admin ParentOrder, :vendorOrderId cho VendorOrder. Không còn các route dạng /orders//cancel.
4. Làm rõ dòng giữ tồn kho trong bảng tổng quan để bao gồm phân bổ hàng thực cho PREORDER sau thanh toán, nhất quán với phần chi tiết nguồn.
5. Thêm ghi chú transaction, idempotent retry, phí và môi trường để hai người triển khai cùng một contract; không biến ví dụ tài chính thành chính sách mặc định.
