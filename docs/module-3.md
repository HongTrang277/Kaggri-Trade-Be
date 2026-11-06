# Module 3 — Sản phẩm, danh mục, xét duyệt và tồn kho

Nhánh `feature/products-inventory` được tạo từ `dev` tại `ab6056e`, đã bao gồm Module 2. Chỉ commit local; không push/merge tự động.

## Thiết kế và quy tắc

Các model mới: Category, Product, ProductRevision, ProductImage, ProductReview, ProductInventory, InventoryAdjustment. Migration mới: `20261105020000_products_inventory` và `20261106000000_product_integrity` (partial unique index một revision mở và CHECK tồn kho/giá/MOQ/preorder). Cả hai đã áp dụng trên database biệt lập `kaggri_test`; chưa áp dụng trên `neondb`.

Product giữ UUID, SKU, slug, chủ sở hữu, visibility và con trỏ publishedRevisionId. Nội dung, giá nguyên VND, MOQ Decimal và ảnh thuộc revision. DRAFT → PENDING_REVIEW → APPROVED / NEEDS_CHANGES / REJECTED. NEEDS_CHANGES cho phép chỉnh sửa và gửi lại. Revision bị từ chối được thay bằng revision mới giữ lịch sử cũ. Revision APPROVED bất biến; khi chỉnh sửa sản phẩm đã xuất bản, hệ thống sao chép nội dung và tham chiếu ảnh sang bản nháp. Giá/ảnh cũ vẫn công khai đến khi Admin duyệt bản mới.

Sửa và duyệt dùng khóa hàng cùng transaction; trạng thái được kiểm tra lại khi ghi. Một sản phẩm không tạo thêm bản nháp khi đang chờ duyệt. Duyệt kiểm tra revision mới nhất, category đang hoạt động và điều kiện bán của Vendor. Quyền HTTP được kiểm soát bằng JWT/RBAC; các thao tác Vendor kiểm tra ownership và selling eligibility.

Tồn kho dùng Decimal(18,3), available = onHand − reserved. API chỉ nhận delta và lý do. Optimistic version cùng transaction giúp cập nhật đồng thời không mất dữ liệu và ghi lịch sử nguyên tử. Stock không âm, không dưới reserved; đơn vị BAG/BOX/BUNCH/PIECE yêu cầu số nguyên. Chưa triển khai reservation. Preorder là thời gian chuẩn bị ước tính, không tạo đơn hay xác nhận nguồn cung.

Ảnh được lưu bằng storage abstraction của Module 2. Metadata nằm ở PostgreSQL; binary ở PRIVATE_STORAGE_DIR. PNG/JPEG được kiểm tra bằng nội dung, tên lưu random. Public endpoint chỉ phục vụ ảnh thuộc revision hiện đang công khai, category active và Vendor đủ điều kiện. Khi gỡ ảnh nháp, file vật lý được giữ để bảo toàn mọi tham chiếu lịch sử; cần bổ sung tác vụ thu gom asset không được tham chiếu nếu vận hành lâu dài.

Public Vendor chỉ có displayName, businessType, province, businessDescription từ hồ sơ được duyệt. Chứng nhận luôn là claim chưa xác minh (`certificationVerified: false`). Không có badge chứng nhận chính thức.

## API (prefix /api/v1)

| Nhóm | Endpoint | Mô tả |
|---|---|---|
| Public | GET /categories | Danh mục active theo thứ tự |
| Admin | POST /admin/categories | Tạo danh mục |
| Admin | PATCH /admin/categories/:categoryId | Cập nhật hoặc vô hiệu danh mục |
| Vendor | GET, POST /vendor/products | Liệt kê riêng / tạo nháp |
| Vendor | GET, PATCH /vendor/products/:productId | Chi tiết / đề xuất nội dung mới |
| Vendor | GET /vendor/products/:productId/revisions | Lịch sử revision |
| Vendor | POST /vendor/products/:productId/submit | Gửi xét duyệt |
| Vendor | PATCH /vendor/products/:productId/visibility | ACTIVE/HIDDEN/ARCHIVED; ACTIVE cần bản đã duyệt |
| Vendor | POST /vendor/products/:productId/images | Multipart upload |
| Vendor | PATCH, DELETE /vendor/products/:productId/images/:imageId | Metadata / gỡ ảnh nháp |
| Vendor | GET, PATCH /vendor/products/:productId/inventory | Xem / điều chỉnh delta |
| Vendor | GET /vendor/products/:productId/inventory/history | Nhật ký điều chỉnh |
| Vendor | PATCH /vendor/products/:productId/preorder | Cấu hình preorder |
| Admin | GET /admin/products | Danh sách theo reviewStatus/category/vendor/search/visibility |
| Admin | GET /admin/products/:productId | Nội dung công khai và đề xuất, lịch sử |
| Admin | POST /admin/products/:productId/decision | revisionId, APPROVE/NEEDS_CHANGES/REJECT, reason |
| Public | GET /products | Catalog phân trang và bộ lọc |
| Public | GET /products/:slug | Chi tiết công khai |
| Public | GET /products/:productId/images/:imageId | Binary ảnh được phép công khai |

Query catalog: page ≥ 1, limit 1–100, search, categoryId, vendorId, province, minPrice, maxPrice, preorderEnabled, availability, sort=newest/priceAsc/priceDesc. Filter, sort và pagination chạy ở PostgreSQL. Visibility và eligibility luôn được áp dụng.

## Chạy và thử Swagger

Yêu cầu Node ≥22.22, PostgreSQL/Neon, DATABASE_URL, DIRECT_URL, hai JWT secret khác nhau dài ≥32 ký tự. PRIVATE_STORAGE_DIR mặc định storage/private; MAX_PRODUCT_IMAGE_MB mặc định 5. Dùng database dev phù hợp và deploy migration theo quy trình nhóm trước khi chạy Module 3, vì `.env` hiện có thể vẫn trỏ neondb chưa có bảng Module 3.

```powershell
npm install
npm run prisma:generate
npm run start:dev
```

Swagger: http://localhost:3000/api/docs. Đăng nhập Admin/Vendor và nhập accessToken vào Authorize. Admin tạo danh mục, Vendor tạo cà chua KG giá 32000 MOQ 5, upload ảnh, chỉnh stock +100 với lý do, bật preorder 3 ngày, rồi submit. Catalog chưa hiện sản phẩm trước duyệt. Admin APPROVE với revisionId. Public thấy giá 32000. Vendor PATCH giá 39000, submit; Public tiếp tục thấy 32000. Admin duyệt revision mới thì Public thấy 39000. Thử stock âm, reservedQuantity giả mạo, ẩn sản phẩm và đình chỉ Vendor để kiểm tra quy tắc truy cập.

Seed Admin + 6 danh mục: `npm run db:seed` (cần ADMIN_EMAIL/PASSWORD/FULL_NAME). Hướng dẫn JSON/CSV và sample ở `seed-data/README.md`.

```powershell
npm run prisma:validate
npm run typecheck
npm run lint
npm test
npm run build
# TEST_DATABASE_URL phải trỏ database biệt lập
npm run test:e2e
npm audit --omit=dev
```

E2E sử dụng fixture Vendor đã duyệt/ký trong database test; quy trình onboarding và chữ ký thật được kiểm tra riêng bằng E2E Module 2. Không dùng các fixture này cho dữ liệu production. Các suite hiện có bước dọn dữ liệu test nên chỉ chạy trên database chuyên dụng.

## Tương thích và giới hạn

Module 2 đã chuyển account sang ACTIVE khi duyệt, nhưng vẫn cần thỏa thuận có hiệu lực để bán. Bổ sung điều kiện để duyệt hồ sơ không kích hoạt lại SUSPENDED. Không thay đổi migration Module 1/2. Không có SRS/OpenAPI riêng trong repo khi tìm kiếm; triển khai theo đặc tả đính kèm và convention hiện có.

WebP không hỗ trợ vì bộ xác thực hiện có chỉ đọc PNG/JPEG. Import JSON/CSV giữ sản phẩm ở DRAFT, không tạo tài khoản giả hay thỏa thuận giả. Chưa triển khai giỏ hàng, đơn hàng, thanh toán, kho đa địa điểm, chứng nhận chính thức hoặc tự động xác minh.

## Kết quả kiểm tra ngày 06/11/2026

Prisma validate, TypeScript typecheck, ESLint, production build: đạt. Unit/regression: 58/58, gồm các kiểm tra Module 1/2 cũ và kiểm tra bổ sung quyền, ownership, giá/MOQ, inventory, parser CSV. PostgreSQL E2E: 3/3 suite đạt (Auth; onboarding và chữ ký; sản phẩm/tồn kho/catalog/import). Module 3 E2E bao gồm upload ảnh, chặn ảnh chưa duyệt, giá cũ khi pending, phê duyệt giá mới, yêu cầu chỉnh sửa, resubmit, từ chối đồng thời, ảnh lịch sử, tồn kho đồng thời, ẩn và đình chỉ Vendor. Import JSON được chạy thật hai lần để kiểm tra idempotency và giữ DRAFT. CSV được kiểm tra bằng unit test parser; import ảnh từ filesystem có triển khai và typecheck nhưng chưa có E2E riêng. Audit production: 0 lỗ hổng. Đây là số test thực thi, không phải tuyên bố mỗi mục trong danh sách 50 yêu cầu đều có một test riêng.

Không có bước deploy production, push hoặc merge. Các file dữ liệu `products-50-vendors.json` và `vendors-50.json` đang có trong thư mục làm việc được giữ nguyên và không đưa vào commit Module 3.
