# Nhập dữ liệu sản phẩm phát triển

## Bộ 50 Vendor và 285 sản phẩm

Bản gốc được giữ nguyên ở `raw/vendors-50.json` và `raw/products-50-vendors.json`. Đây là dữ liệu giả lập. Các thông tin đăng ký, người đại diện và địa chỉ trong bộ này không phải bằng chứng pháp lý.

Chạy từ thư mục gốc repo:

```powershell
npm run data:prepare
```

Lệnh này chỉ đọc/chuyển đổi file, không ghi database. Kết quả: `prepared/vendors.json` (50 hồ sơ nháp), `products.json` (285 sản phẩm), `categories.json` (9 danh mục), `inventory-scenarios.json` (5 tình huống kiểm thử riêng), `vendor-mapping.json`, `image-sources.json`, `data-quality-report.json`. Chạy lại sẽ tái tạo các file prepared, vì vậy lưu các sửa mapping/ảnh riêng trước khi chạy lại.

Mapping sử dụng VND001…VND050 → contact_email, không ghép theo tên hiển thị. Script xác thực liên kết vendor_id/tên/nhóm hàng, ID/email trùng, đơn vị, giá, số lượng và preorder. kg→KG, thùng→BOX, bó→BUNCH, cây/chậu→PIECE; đơn vị gốc vẫn được giữ trong attributes. Có 9 danh mục: 6 nhóm ban đầu và flowers-plants, tea-coffee, agricultural-byproducts. Chè tươi và cà phê vào trà/cà phê; gừng và sắn đã sấy/khô vào nông sản khô; trấu vào phụ phẩm, tách khỏi ngũ cốc thực phẩm. Bảng mapping nằm ở `src/modules/products/collected-data.ts`. Shelf life dạng khoảng hoặc cây lâu năm được giữ nguyên dưới attributes.shelfLifeDescription thay vì tự suy diễn thành số ngày. Xuất xứ vẫn là thông tin chưa xác minh.

### Vendor đã chuẩn hóa là hồ sơ NHÁP

Mỗi dòng vendors.json chứa sourceVendorId, email, applicationDraft và missingBeforeSubmission. Loại hình tiếng Việt được đổi sang enum nghiệp vụ (HTX→COOPERATIVE, Doanh nghiệp→ENTERPRISE, Hộ kinh doanh→HOUSEHOLD_BUSINESS, Cá nhân sản xuất→INDIVIDUAL_PRODUCER). applicationDraft đã qua DTO cập nhật hồ sơ hiện có: không đưa số điện thoại 000, mã đăng ký MOCK hoặc khu sản xuất vào các trường liên hệ/pháp lý/quận-huyện. Các giá trị nguồn được giữ ở sourceOnly để đối chiếu. Không tự dựng mã số thuế, số đăng ký hoặc quận/huyện. Tên hiển thị và mô tả có nhãn DEMO; sellingEligible=false, accountStatus=ONBOARDING_REQUIRED, onboardingStatus=DRAFT.

Đây là sửa lỗi dữ liệu đầu vào thành hồ sơ nháp hợp lệ, KHÔNG phải xác nhận 50 Vendor đủ điều kiện bán. Muốn submit vẫn phải cung cấp contactPhone, district, tài liệu bắt buộc và registrationNumber/taxCode theo loại hình. Không gửi toàn bộ wrapper vendors.json vào API: chỉ applicationDraft dùng cho PATCH /vendor/onboarding. File không chứa mật khẩu và không tự tạo user hay chữ ký.

### Tình huống inventory riêng

File inventory-scenarios.json tách khỏi 285 sản phẩm để không làm sai số liệu nguồn. Có 5 importKey scenario-demo:* cho hết hàng không preorder, hết hàng có preorder, stock dưới MOQ không/có preorder và MOQ 0.5 kg/stock 10.5 kg. File được nhập qua cùng importer khi Vendor đủ điều kiện. Các fixture mang nhãn TEST và dùng đơn vị KG cho lượng lẻ; không tạo lượng lẻ cho BOX/BUNCH/PIECE.

### Nạp database theo workflow hiện có

1. Chọn database **development riêng** trong DATABASE_URL/DIRECT_URL của `.env`. Không dùng database production để thử bộ dữ liệu giả lập, và không dùng database E2E vì test sẽ dọn dữ liệu.
2. Chạy `npm run db:migrate:deploy`, sau đó `npm run db:seed` để có Admin và 6 danh mục (cần biến ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_FULL_NAME).
3. Trên Swagger, đăng nhập Admin và gọi `POST /api/v1/admin/categories` cho ba danh mục bổ sung từ prepared/categories.json: `{"name":"Hoa và cây trồng","slug":"flowers-plants","displayOrder":7}`, `{"name":"Trà và cà phê","slug":"tea-coffee","displayOrder":8}`, `{"name":"Phụ phẩm nông nghiệp","slug":"agricultural-byproducts","displayOrder":9}`. Chỉ tạo một lần; 6 danh mục còn lại đã có từ db:seed.
4. Đăng ký tài khoản VENDOR tương ứng email trong prepared/vendor-mapping.json hoặc sửa mapping sang các tài khoản hiện có. Vendor phải hoàn tất hồ sơ, được Admin duyệt và ký thỏa thuận theo Module 2. File vendors-50.json tự nó không tạo tài khoản, không có mật khẩu và không chứng minh điều kiện bán. Không tự giả lập hồ sơ đã duyệt hoặc chữ ký để vượt qua bước này trong importer thông thường.

Riêng môi trường development giả lập được chủ dự án yêu cầu để dựng giao diện có lệnh `npm run demo:populate`, chỉ chạy trên kaggri_dev_demo với cờ cho phép fixture. Nó thực thi workflow qua domain service bằng bằng chứng/chữ ký DEMO, không xác minh pháp lý thật, và phân bố trạng thái sản phẩm phục vụ UI. Không dùng lệnh này cho Vendor thật hoặc database production. Xem `docs/swagger-demo.md` để chạy và khôi phục ảnh local trên máy đồng đội bằng `npm run demo:populate -- --images-only`.
5. Chạy kiểm tra trước khi ghi, rồi mới nạp:

```powershell
npm run db:import-products -- seed-data/prepared/products.json seed-data/prepared/vendor-mapping.json --dry-run
npm run db:import-products -- seed-data/prepared/products.json seed-data/prepared/vendor-mapping.json
```

Chỉ chạy lệnh ghi khi dry-run không báo lỗi. Dry-run vẫn cần kết nối DB để kiểm tra tài khoản và danh mục. Kết quả báo created/skipped/errors theo dòng. Nếu mới có một số Vendor đủ điều kiện, chỉ lấy các dòng sản phẩm của họ để nhập; script vẫn báo lỗi cho các dòng còn lại và có thể đã nhập các dòng hợp lệ. Chạy lại không tạo trùng nhờ importKey `collected-demo:SPxxxx`. Sản phẩm nhập luôn DRAFT: Vendor submit, Admin duyệt rồi mới xuất hiện ở catalog.

### Ảnh

Hai file nguồn chứa 955 tham chiếu ảnh (616 URL khác nhau). Bộ chuyển đổi chỉ nhận HTTPS trên host Wikimedia trong allowlist, loại query tracking và giữ đối tượng tham chiếu trong prepared/image-sources.json hoặc vendors.json. availability=NOT_CHECKED, contentReview/licenseReview=PENDING, usableForPublication=false. Các tuyên bố verified_on trong metadata nguồn không được kế thừa thành xác minh của hệ thống. images rỗng để tránh nhập nhầm URL chưa được duyệt thành ảnh sản phẩm.

Nó không tải URL tự động và không tạo ảnh giả. Muốn nhập ảnh, kiểm tra file ảnh, nội dung minh họa và thông tin tác giả/giấy phép ở trang nguồn rồi chuẩn bị PNG/JPEG trong `prepared/images/products/`. Thêm tên file tương đối vào images của prepared/products.json, ví dụ `["SP0001-main.jpg"]`, trước khi import lần đầu. Nếu sản phẩm đã nhập rồi, thêm ảnh bằng API Vendor vì importer bỏ qua importKey đã có. Ảnh Vendor (avatar/cover) được giữ dạng tham chiếu; Module 3 chưa có luồng nhập avatar/cover Vendor. File attribution vendors-50-image-sources.json được metadata nhắc tới nhưng chưa được cung cấp, nên không tuyên bố đã có đủ attribution.

## Kiểm tra chất lượng

`npm test` kiểm tra trực tiếp cả hai file nguồn: mapping từng nhóm, ownership, an toàn URL, toàn bộ 50 applicationDraft qua UpsertVendorApplicationDto và toàn bộ 285 nội dung sản phẩm qua ProductContentDto. data-quality-report.json luôn báo productionReady=false: đây là dữ liệu giả lập, hồ sơ nháp thiếu thông tin thực và ảnh chưa được xác minh. Không bỏ qua các điều kiện onboarding/approval để nhập sản phẩm.

## Định dạng import chung

Chạy `npm run db:import-products -- seed-data/products.example.json seed-data/vendor-mapping.example.json`.

`vendor-mapping` ánh xạ nhãn do người thu thập đặt sang email tài khoản Vendor duy nhất. Script gọi `VendorEligibilityService.assertCanSell`, bao gồm hiệu lực thỏa thuận; sản phẩm luôn được tạo ở trạng thái DRAFT. `importKey` là khóa ổn định bắt buộc, giúp chạy lại không sinh trùng dữ liệu.

Hỗ trợ JSON và CSV (UTF-8, dòng đầu là tên cột, dấu phẩy, trường có dấu phẩy dùng dấu nháy kép). Tên cột dùng như file JSON mẫu; categorySlug là tên mã dễ đọc, saleUnit dùng KG/BAG/BOX/BUNCH/PIECE. Mapping sử dụng email vì tên hiển thị có thể trùng. Người thu thập không cần UUID/SKU/slug sản phẩm.

Thêm `--dry-run` để chỉ kiểm tra mà không ghi. Mỗi dòng được xác thực trước khi ghi; lỗi báo số dòng, các dòng hợp lệ vẫn được nhập. Mỗi sản phẩm, ảnh và tồn kho được ghi trong một transaction. Chạy lại bỏ qua importKey đã có.

Trường `images` là mảng tên file trong JSON hoặc các tên phân cách bằng `|` trong CSV. File phải nằm ở `seed-data/images/products/` tương đối với file dữ liệu, tối đa 5 ảnh PNG/JPEG, 5 MB/ảnh. Script xác thực nội dung, chặn đường dẫn ra ngoài thư mục kể cả symlink, không tải URL từ Internet.

Các trường mở rộng được hỗ trợ: originDistrict, variety, grade, packagingDescription, storageCondition, shelfLifeDays, certificationClaims, attributes. Chứng nhận là tuyên bố chưa xác minh. File mẫu chỉ có dữ liệu hư cấu; thay mapping bằng tài khoản Vendor có thật đã hoàn tất onboarding và ký thỏa thuận trước khi chạy.
