# Môi trường demo để kiểm tra API Module 1–3

## Trạng thái môi trường

Database Neon development riêng: `kaggri_dev_demo`. Đây là database khác `neondb` và `kaggri_test`, cùng project Neon. Cả 4 migration hiện có đã áp dụng. Không chạy E2E cleanup trên database này; guard E2E yêu cầu database có tên test.

Cấu hình và mật khẩu ở `.env.demo` (đã bị Git ignore). `.env` hiện có được giữ nguyên. API bind `127.0.0.1`, port mặc định 3000. Không dùng `npm run start:dev` để vào môi trường này, vì lệnh đó có thể đọc `.env` khác. Dùng lệnh chuyên biệt:

```powershell
npm run start:demo
```

Swagger: http://localhost:3000/api/docs. OpenAPI JSON: http://localhost:3000/api/docs-json. Catalog: http://localhost:3000/api/v1/products.

`start:demo` đọc trực tiếp `.env.demo` và kiểm tra tên database cùng cờ development trước khi khởi động. Nếu code thay đổi, chạy `npm run build` rồi khởi động lại. Dừng server bằng Ctrl+C nếu chạy trong terminal.

## Tài khoản

| Vai trò | Email | Mật khẩu lấy từ .env.demo |
|---|---|---|
| Admin | demo.admin@example.com | ADMIN_PASSWORD |
| Vendor | demo.vendor@example.com | DEMO_PASSWORD |
| Buyer | demo.buyer@example.com | DEMO_PASSWORD |

Các mật khẩu được sinh ngẫu nhiên lúc setup lần đầu, không ghi trong tài liệu hoặc commit. Không đổi mật khẩu bằng cách sửa .env.demo sau khi tạo user: file cấu hình không tự thay mật khẩu đã hash trong DB.

Trong Swagger, dùng POST /api/v1/auth/login, lấy data.accessToken, bấm Authorize và dán token. Khi đổi vai trò cần thay token tương ứng; đăng nhập không tự thay token Authorize của Swagger. Có giới hạn đăng nhập 5 lần/phút theo IP, nếu gặp 429 thì đợi trước khi thử tiếp.

## Fixture đang có

- 9 danh mục sản phẩm active.
- 1 Vendor đã đi qua API cập nhật hồ sơ → upload tài liệu → submit → Admin duyệt → Vendor ký số → Kaggri ký số; selling eligibility được kiểm tra bằng API.
- 1 Buyer để kiểm tra đăng nhập, profile, catalog và chặn thao tác Vendor/Admin.
- 4 sản phẩm cơ bản lấy nội dung từ bộ dữ liệu đã chuẩn hóa, gắn với Vendor demo riêng. Lệnh demo:populate ở phần dưới bổ sung bộ 50 Vendor/285 sản phẩm cùng các tình huống tồn kho, ngoài 4 bản ghi này.

| Sản phẩm | Trạng thái | Tồn kho | Có trong catalog? |
|---|---|---|---|
| [DEMO] Cà chua | Đã duyệt; đã thử giá 32000 → đề xuất 39000 → duyệt | 100 KG | Có, giá sau duyệt 39000 VND/KG |
| [DEMO] Xà lách thủy canh | DRAFT | 100 KG | Không |
| [DEMO] Chè xanh búp tươi | PENDING_REVIEW | 100 KG | Không |
| [DEMO] Gừng sấy khô | Đã duyệt, preorder 3 ngày | 0 KG | Có, PREORDER_AVAILABLE |

ID và slug cụ thể lưu ở `storage/demo/manifest.json`, cùng applicationId và agreementId. Kết quả kiểm tra HTTP lưu ở `storage/demo/api-checks.json`. File và ảnh binary trong storage không được commit.

## Các bước thử thủ công

1. Public: GET /categories và /products; chỉ thấy cà chua và gừng khô. GET chi tiết/ảnh sản phẩm đã duyệt được phép, sản phẩm nháp/chờ duyệt bị 404.
2. Vendor: GET /vendor/onboarding, /vendor/agreements, /vendor/selling-eligibility. Kiểm tra hồ sơ, thỏa thuận, PDF và audit trail. Eligibility phải true.
3. Vendor: GET /vendor/products, chi tiết, revisions và inventory/history. Với xà lách DRAFT, thử sửa nội dung, upload/thay/gỡ ảnh, rồi submit.
4. Admin: GET /admin/products và chi tiết sản phẩm. Dùng revisionId của chè/xà lách để APPROVE, NEEDS_CHANGES hoặc REJECT. Hai quyết định sau cần reason.
5. Public: kiểm tra sản phẩm vừa duyệt hiện catalog. Khi Vendor đề xuất giá mới trên cà chua và submit, giá công khai vẫn giữ giá cũ cho đến khi Admin duyệt.
6. Vendor: thử điều chỉnh stock bằng changeQuantity và reason. Stock âm hoặc thấp hơn reserved bị từ chối; gửi reservedQuantity trong request bị validation chặn.
7. Vendor: thử preorder, HIDDEN/ACTIVE/ARCHIVED. Public kiểm tra lại catalog sau mỗi thay đổi.
8. Buyer: gọi endpoint Vendor/Admin để xác nhận 403. Public vendor information không có email, phone, địa chỉ riêng hoặc tài liệu pháp lý.

Không nên tiếp tục chạy demo:setup giữa chừng nếu bạn đã tự thay đổi trạng thái/giá/tồn kho: script kiểm tra các trạng thái fixture dự kiến, nên có thể báo khác kỳ vọng. Script không reset hay xóa dữ liệu để che lỗi.

## Tính chất của hồ sơ và ảnh demo

Hồ sơ có tên DEMO, địa chỉ và địa phương giả lập. Số +999000000001 là giá trị thử nghiệm không đại diện liên hệ thực; nó chỉ đáp ứng định dạng chuỗi của DTO hiện tại. PDF upload ghi rõ DEVELOPMENT FIXTURE/NO LEGAL VALIDITY. Ảnh sản phẩm và ảnh ký là PNG tự tạo có chữ DEMO, không phải ảnh nông sản thực hay chữ ký cá nhân. Chúng chỉ phục vụ việc thực thi luồng API trong database development biệt lập.

Không có PKI, chứng nhận chính thức hoặc xác minh pháp lý thực. Không chuyển các fixture này sang production. Các hồ sơ trong raw/prepared vẫn là nguồn giả lập được giữ nguyên; các tài khoản do demo:populate tạo là fixture development riêng, không phải Vendor thật đã được xác minh.

## Tạo lại cấu hình hoặc kiểm tra setup

```powershell
npm run data:prepare
npm run demo:setup
npm run start:demo
```

demo:setup tạo database nếu chưa tồn tại, tạo .env.demo nếu chưa có, deploy migration, seed Admin/danh mục, build, tạm chạy server và chuẩn bị fixture qua HTTP API. Khi hoàn tất, server tạm dừng; start:demo dùng để phục vụ Swagger lâu dài. Chạy lại trên fixture chưa bị sửa được kiểm tra để không tạo trùng. Không chạy nếu port 3000 đang phục vụ ứng dụng khác. Không có bước push hoặc merge.

## Bộ dữ liệu đầy đủ cho nhóm làm giao diện

Lệnh bổ sung: `npm run demo:populate`. Lệnh chỉ chấp nhận `.env.demo` với DATABASE_URL và DIRECT_URL trỏ đúng `kaggri_dev_demo`, NODE_ENV=development, DEMO_FIXTURES_ENABLED=true và HOST=127.0.0.1.

Nó thêm 50 tài khoản `vendor001@example.com` … `vendor050@example.com`, giữ nguyên ba tài khoản cơ bản. Mật khẩu của các Vendor bổ sung dùng DEMO_PASSWORD trong .env.demo. Các hồ sơ được đánh dấu DEMO; script gọi các domain service đăng ký, upload bằng chứng fixture, submit, Admin duyệt, tạo phiên ký và hoàn tất hai chữ ký fixture. Không gán trực tiếp trạng thái đủ điều kiện bán hoặc bỏ qua VendorEligibilityService.

285 sản phẩm được gắn đúng Vendor theo vendorLabel và importKey. Thêm 5 sản phẩm tình huống inventory; giữ nguyên 4 sản phẩm demo cơ bản. Tổng dự kiến: 53 tài khoản, 51 Vendor và 294 sản phẩm nếu chưa có dữ liệu tự thêm. Sản phẩm được phân bố vào APPROVED, DRAFT, PENDING_REVIEW, NEEDS_CHANGES, REJECTED, HIDDEN và ARCHIVED để có dữ liệu cho cả catalog, Vendor lẫn Admin. Phần lớn sản phẩm được duyệt để thử tìm kiếm, lọc, sắp xếp và phân trang. Chi tiết số lượng thực tế được lưu ở storage/demo/bulk-data-report.json sau mỗi lần chạy.

Ảnh vẫn là PNG minh họa có chữ DEMO, không phải ảnh thật trong các URL Wikimedia chưa được kiểm tra. Các thông tin liên hệ/đăng ký được bổ sung để thực thi workflow chỉ là placeholder development có nhãn DEMO, không sửa ngược dữ liệu raw/prepared hoặc tự tuyên bố là thông tin đã xác minh.

### Máy khác dùng chung database

Nhận `.env.demo` qua kênh riêng, không commit file này, rồi chạy:

```powershell
npm ci
npm run build
npm run demo:populate -- --images-only
npm run start:demo
```

Ở máy đồng đội, --images-only chỉ đọc dữ liệu cloud và khôi phục ảnh local, không tạo/duyệt/sửa tài khoản hoặc sản phẩm. Khi chạy populate đầy đủ với dữ liệu đã tồn tại và đúng trạng thái fixture, lệnh không tạo trùng user/product. Cả hai chế độ khôi phục các file ảnh PNG DEMO còn thiếu trên máy đó theo đúng storage key, chỉ khi SHA-256 trong DB khớp ảnh fixture được sinh lại. Việc này cần thiết vì PostgreSQL ở cloud nhưng binary file vẫn lưu local.

Nếu cần xem cả giấy tờ và PDF thỏa thuận đã sinh ở máy thiết lập ban đầu, phải nhận thêm thư mục `storage/demo/private` qua kênh chia sẻ riêng, giữ nguyên cấu trúc. Script không tái tạo hoặc sửa hash của các PDF đã ký để giả làm bản gốc. Đây là giới hạn storage local hiện tại; không suy ra rằng chỉ chia sẻ connection string là đã có toàn bộ binary trên máy khác.

Muốn ký số trên cùng database demo từ máy khác, nhận thêm `storage/demo/signing` và `.env.signing-demo` của máy thiết lập ban đầu. Nếu không, máy đó tự tạo CA riêng và báo các chữ ký cũ là không đáng tin. Xem [digital-signatures.md](digital-signatures.md).

Nếu người test đã tự thay đổi dữ liệu, script không reset dữ liệu đó. Fixture không còn đúng trạng thái dự kiến sẽ được báo lỗi thay vì âm thầm ghi đè. Không chạy các lệnh E2E cleanup trên database development này.
