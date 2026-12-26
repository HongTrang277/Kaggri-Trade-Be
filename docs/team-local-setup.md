# Hướng dẫn thành viên chạy backend và Swagger trên máy cá nhân

Ngày cập nhật: 06/11/2026.

> **Từ 26/12/2026 hãy dùng bản mới:** [Chạy bản demo dùng chung dữ liệu trên cloud](pbl6-cloud.md). Database `kaggri_dev_demo` trong tài liệu này giữ dữ liệu cũ và chưa có bảng cho đơn định kỳ và ký số.

## 1. Môi trường sẽ sử dụng

- Backend: NestJS, chạy trên máy của mỗi thành viên.
- Database: PostgreSQL trên Neon cloud, tên `kaggri_dev_demo`.
- Swagger trên máy cá nhân: http://localhost:3000/api/docs.
- API base URL để kết nối frontend: http://localhost:3000/api/v1.
- Không cần cài PostgreSQL local hoặc Docker khi dùng database demo cloud này.

Mỗi người chạy một backend local nhưng cùng truy cập database demo cloud. Thao tác tạo/sửa/xóa qua API sẽ ảnh hưởng dữ liệu chung của nhóm.

Database demo hiện đã được áp dụng migration và nạp dữ liệu. Tại lần kiểm tra ngày 06/11/2026 có 53 tài khoản, 51 Vendor, 9 danh mục, 294 sản phẩm và 233 sản phẩm công khai. Các con số có thể thay đổi khi nhóm test.

Không dùng `neondb` để thử dữ liệu demo. Không dùng `kaggri_test` để phát triển giao diện vì E2E có bước dọn dữ liệu.

## 2. Những thứ cần chuẩn bị

1. Git.
2. Node.js phiên bản **22.22 trở lên**, kèm npm.
3. Quyền truy cập repo backend.
4. File **`.env.demo` nhận riêng từ người quản lý dự án**.

Kiểm tra trong terminal:

```powershell
git --version
node --version
npm --version
```

Nếu đang dùng công cụ quản lý nhiều phiên bản Node, chọn đúng phiên bản trước khi cài dependency và chạy backend.

### Vì sao phải nhận .env.demo riêng?

File chứa connection string Neon, JWT secret và mật khẩu tài khoản demo nên không được commit lên Git. Clone/pull repo sẽ không tự có file này.

Đề nghị người quản lý gửi bản `.env.demo` dành cho database `kaggri_dev_demo` qua kênh chia sẻ riêng. Không dán nội dung file vào issue, commit, ảnh chụp công khai hoặc source frontend.

## 3. Clone repo lần đầu

Tại thư mục muốn đặt dự án:

```powershell
git clone --branch dev https://github.com/HongTrang277/Kaggri-Trade-Be.git
cd Kaggri-Trade-Be
```

Nếu thư mục dự án đã tồn tại thì không clone đè; dùng bước cập nhật bên dưới.

## 4. Nếu đã có repo local

Trước tiên kiểm tra thay đổi cá nhân:

```powershell
git status
```

Nếu có thay đổi chưa commit, hãy lưu/commit hoặc xử lý chúng trước khi chuyển nhánh. Không dùng reset hard để cập nhật vì sẽ mất thay đổi cá nhân.

Khi working tree phù hợp để chuyển nhánh:

```powershell
git fetch origin
git switch dev
git pull --ff-only origin dev
```

Nếu local chưa có nhánh dev:

```powershell
git switch --track origin/dev
```

Nếu pull báo nhánh bị phân kỳ, dừng và trao đổi với người quản lý; không force push để ghi đè nhánh chung.

## 5. Đặt file cấu hình đúng vị trí

Đặt `.env.demo` tại thư mục gốc backend, cùng cấp `package.json`:

```text
Kaggri-Trade-Be/
├── .env.demo           ← Nhận riêng từ nhóm
├── package.json
├── package-lock.json
├── prisma/
├── scripts/
├── src/
└── docs/
```

Chú ý Windows có thể ẩn phần mở rộng: tên phải là `.env.demo`, không phải `.env.demo.txt`.

File được cấp cần có các biến sau; bảng này chỉ liệt kê tên biến, không cung cấp credential:

| Biến | Mục đích |
|---|---|
| NODE_ENV=development | Chế độ development |
| HOST=127.0.0.1 | Backend phục vụ trên máy cá nhân |
| PORT=3000 | Cổng API/Swagger mặc định |
| DATABASE_URL | Kết nối ứng dụng tới kaggri_dev_demo |
| DIRECT_URL | Kết nối trực tiếp tới cùng database |
| JWT_ACCESS_SECRET | Secret access token |
| JWT_REFRESH_SECRET | Secret refresh token, khác access secret |
| PRIVATE_STORAGE_DIR=storage/demo/private | Thư mục file riêng tư local |
| DEMO_FIXTURES_ENABLED=true | Cho phép công cụ fixture development |
| ADMIN_EMAIL, ADMIN_PASSWORD | Tài khoản Admin demo |
| DEMO_VENDOR_EMAIL, DEMO_BUYER_EMAIL | Tài khoản Vendor/Buyer cơ bản |
| DEMO_PASSWORD | Mật khẩu Vendor/Buyer demo và các Vendor bổ sung |

Không tự thay DATABASE_URL thành database production. `start:demo` kiểm tra cấu hình để chỉ chấp nhận database có tên `kaggri_dev_demo`.

## 6. Cài dependency và build

Chạy từ thư mục chứa package.json:

```powershell
npm ci
npm run build
```

`npm ci` cài theo package-lock và chạy postinstall sinh Prisma Client. Nếu cần sinh lại client:

```powershell
npm run prisma:generate
```

Không cần tự chạy `CREATE DATABASE`, seed tài khoản hoặc nhập lại toàn bộ JSON để dùng database cloud đã có dữ liệu.

## 7. Khôi phục ảnh DEMO trên máy cá nhân

PostgreSQL lưu metadata ảnh; binary được lưu local, không nằm trên Git. Dùng:

```powershell
npm run demo:populate -- --images-only
```

Chế độ này:

- Đọc database demo, không tạo/duyệt/sửa tài khoản hay sản phẩm.
- Sinh lại đúng PNG placeholder DEMO.
- Khôi phục file ảnh còn thiếu theo storage key, chỉ với ảnh có SHA-256 khớp fixture.
- Không tải ảnh Wikimedia hoặc tuyên bố ảnh là ảnh nông sản thật.

**Nếu npm báo Missing script: demo:populate:** phiên bản code đang có chưa chứa công cụ mới. Kiểm tra đã pull đúng dev; nếu remote dev chưa có, yêu cầu người quản lý push phần script mới trước khi làm bước này. Tài liệu này không đồng nghĩa các thay đổi local đã được đẩy lên remote.

### Nếu cần xem giấy tờ và PDF thỏa thuận

Chế độ images-only không tái tạo PDF lịch sử hoặc PDF đã ký. Nhận thêm thư mục `storage/demo/private` của môi trường demo từ người thiết lập, qua kênh chia sẻ riêng, và giữ nguyên cấu trúc đường dẫn trong repo.

Không chép nhầm giấy tờ production, không commit thư mục storage. Không ghi đè file có sẵn nếu chưa kiểm tra với người quản lý.

Nếu chỉ dựng catalog/chi tiết sản phẩm, khôi phục PNG bằng images-only là đủ cho ảnh placeholder hiện tại. Để test màn xem giấy tờ và thỏa thuận, cần thêm các PDF tương ứng.

## 8. Khởi động backend demo

```powershell
npm run start:demo
```

Giữ terminal này mở trong lúc test. Khi ứng dụng khởi động thành công, mở:

- Swagger: http://localhost:3000/api/docs
- OpenAPI JSON: http://localhost:3000/api/docs-json
- Catalog: http://localhost:3000/api/v1/products

`start:demo` đọc trực tiếp `.env.demo` trước khi khởi tạo ứng dụng. Không thay bằng `npm run start:dev` trong hướng dẫn này, vì lệnh đó sử dụng cơ chế cấu hình mặc định và có thể đọc `.env` khác.

Khi muốn dừng, nhấn Ctrl+C. Sau khi sửa code backend, dừng server, chạy lại `npm run build`, rồi `npm run start:demo`.

## 9. Đăng nhập và dùng Swagger

| Vai trò | Email | Mật khẩu lấy từ .env.demo |
|---|---|---|
| Admin | demo.admin@example.com | ADMIN_PASSWORD |
| Vendor cơ bản | demo.vendor@example.com | DEMO_PASSWORD |
| Buyer | demo.buyer@example.com | DEMO_PASSWORD |
| 50 Vendor bổ sung | vendor001@example.com đến vendor050@example.com | DEMO_PASSWORD |

Ví dụ trong Swagger:

1. Mở nhóm Xác thực → POST /api/v1/auth/login.
2. Nhập email và **giá trị thực** của biến mật khẩu, không nhập chữ DEMO_PASSWORD.
3. Nếu trong .env.demo có dấu nháy bao ngoài giá trị, không đưa dấu nháy đó vào mật khẩu.
4. Execute, sao chép `data.accessToken`.
5. Bấm Authorize và dán token; giao diện bearerAuth nhận token, không cần tự thêm chữ Bearer.
6. Gọi API phù hợp với vai trò.

Đăng nhập không tự thay token trong Authorize. Khi chuyển từ Vendor sang Admin phải thay token. Hệ thống giới hạn đăng nhập 5 lần/phút theo IP; gặp 429 thì chờ trước khi thử tiếp.

## 10. Kiểm tra nhanh đã chạy đúng môi trường

| Kiểm tra | Kết quả mong đợi |
|---|---|
| GET /api/v1/categories | 9 danh mục active, trừ khi nhóm đã thay đổi |
| GET /api/v1/products?page=1&limit=20 | Nhiều sản phẩm và pagination.total; tại lần kiểm tra là 233 sản phẩm công khai |
| GET /api/v1/products?page=2&limit=20 | Trang tiếp theo, không lặp cùng toàn bộ ID trang 1 |
| Mở URL ảnh từ images[].url trên backend local | Có ảnh placeholder DEMO |
| Vendor đăng nhập → GET /vendor/products | Chỉ thấy sản phẩm của Vendor đó |
| Vendor đăng nhập → GET /vendor/selling-eligibility | Fixture Vendor đã hoàn tất có eligible=true |
| Vendor gọi GET /admin/products | 403, đúng phân quyền |
| Admin gọi GET /admin/products | Có danh sách và các trạng thái duyệt |

Không phải cả 294 sản phẩm đều xuất hiện public. Bộ dữ liệu có nháp, chờ duyệt, cần sửa, bị từ chối, ẩn và lưu trữ để phục vụ giao diện quản trị.

## 11. Kết nối frontend

Frontend gọi backend trên chính máy đang chạy:

```text
API_BASE_URL=http://localhost:3000/api/v1
```

Không đưa DATABASE_URL, DIRECT_URL, JWT secret hoặc file .env.demo vào frontend. Frontend chỉ gọi HTTP API, không kết nối trực tiếp PostgreSQL.

Backend hiện cho phép CORS với http://localhost:4200 và http://127.0.0.1:4200. Nếu FE chạy cổng khác, cần thống nhất thay cấu hình CORS backend hoặc dùng dev proxy; Swagger vẫn có thể chạy dù FE bị CORS chặn.

URL ảnh trả về có thể là đường dẫn tương đối bắt đầu `/api/v1/products/...`. Nếu FE và BE khác cổng, ghép với origin backend `http://localhost:3000`, không ghép thêm `/api/v1` lần nữa và không dùng nhầm origin frontend.

## 12. Database đã có sẵn: không chạy lại các lệnh nào?

Để tham gia dùng chung database hiện có, thông thường chỉ cần ci → build → images-only → start:demo. Không tự chạy:

- Prisma reset hoặc các lệnh xóa/truncate dữ liệu.
- E2E cleanup trên database development.
- `npm run demo:populate` không có --images-only nếu chỉ cần phục hồi ảnh.
- `npm run demo:setup` chỉ để xem Swagger: đây là công cụ thiết lập, không phải lệnh khởi động thường ngày.

Nếu sau này dev có migration mới, nhóm cần thống nhất người áp dụng vào database dùng chung. Người quản lý dùng cấu hình đúng database và quy trình migrate deploy. Không tự chạy `npm run db:migrate` hoặc migrate deploy từ một `.env` khác vì có thể trỏ nhầm database. Chạy start:demo không tự áp dụng migration.

## 13. Xử lý lỗi thường gặp

| Lỗi | Cách kiểm tra |
|---|---|
| Không tìm thấy .env.demo | Kiểm tra file nằm cạnh package.json và không bị thêm .txt |
| Node không đúng phiên bản/Prisma cài lỗi | Kiểm tra node --version; chọn Node ≥22.22 rồi cài lại bằng npm ci |
| Không tìm thấy dist/main.js | Chạy npm run build |
| Không có demo:populate | Pull phiên bản dev có script mới hoặc liên hệ người quản lý |
| EADDRINUSE/cổng 3000 bận | Dừng đúng backend đang chạy; không chạy đồng thời hai server trên cùng cổng |
| Không kết nối được Neon | Kiểm tra Internet, credential và database trong .env.demo; không gửi connection string công khai |
| Thiếu bảng/cột Prisma | Có thể database sai hoặc chưa áp dụng migration; báo người quản lý, không reset |
| Catalog chỉ có vài sản phẩm | Kiểm tra đúng kaggri_dev_demo, query filter và pagination.total |
| Ảnh lỗi sau khi dùng chung DB | Chạy images-only; xác nhận đang gọi URL backend đúng cổng |
| Giấy tờ/PDF thỏa thuận không tải được | Kiểm tra quyền và các file storage/demo/private đã được nhận riêng |
| 401 | Token thiếu/hết hạn; đăng nhập và cập nhật Authorize |
| 403 | Kiểm tra vai trò, tài khoản và điều kiện bán; không sửa DB để bỏ qua guard |
| 429 ở login | Chờ qua cửa sổ giới hạn rồi thử lại |
| Swagger được nhưng FE gọi lỗi CORS | Kiểm tra FE origin và cấu hình/proxy như mục 11 |

## 14. Checklist bàn giao cho thành viên mới

- [ ] Clone/pull đúng nhánh dev và có script demo:populate.
- [ ] Node ≥22.22.
- [ ] Nhận .env.demo đúng môi trường qua kênh riêng.
- [ ] npm ci và npm run build thành công.
- [ ] Chạy images-only để có ảnh placeholder local.
- [ ] Nếu cần test giấy tờ/thỏa thuận, nhận thêm binary demo/private.
- [ ] npm run start:demo thành công, Swagger mở được.
- [ ] Catalog có dữ liệu và pagination; ảnh mở được.
- [ ] Đăng nhập đúng vai trò và đặt token trong Authorize.
- [ ] Không reset DB chung hoặc đưa credential vào Git/frontend.

Tài liệu liên quan: [Môi trường demo và luồng test](swagger-demo.md), [Chuẩn bị và nhập dữ liệu](../seed-data/README.md), [Danh mục dữ liệu](data-dictionary-categories.md).
