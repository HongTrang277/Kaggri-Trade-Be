# Chạy bản demo dùng chung dữ liệu trên cloud

Dành cho thành viên nhóm. Backend và web chạy trên máy bạn, còn dữ liệu nằm ở database chung `kaggri_pbl6_cloud_demo` trên Neon. Bạn **không cần cài PostgreSQL**.

## Chuẩn bị

- Git và Node.js **22.22 trở lên**.
- File `kaggri-cloud-demo.zip`, xin trưởng nhóm qua kênh riêng. Trong đó có mật khẩu database và khóa ký, **không đưa lên GitHub hay nhóm chat công khai**.

## Cài lần đầu

1. Lấy code mới nhất của nhánh `dev` ở cả hai repo:

   ```powershell
   git clone --branch dev https://github.com/HongTrang277/Kaggri-Trade-Be.git
   git clone --branch dev https://github.com/HongTrang277/Kaggri-Trade-Fe.git
   ```

   Nếu đã có sẵn repo thì chạy `git switch dev` rồi `git pull` trong từng thư mục.

2. Giải nén `kaggri-cloud-demo.zip` **thẳng vào thư mục backend**. Kết quả phải như sau:

   ```text
   Kaggri-Trade-Be/
   ├── .env.pbl6-cloud
   ├── .env.signing-pbl6-cloud
   ├── storage/pbl6-cloud/private/    ảnh sản phẩm, giấy tờ, PDF
   ├── storage/pbl6-cloud/signing/    khóa ký của Kaggri (bản demo)
   └── package.json
   ```

3. Cài thư viện. Trong thư mục backend:

   ```powershell
   npm ci
   npm run build
   ```

   Trong thư mục web:

   ```powershell
   npm ci
   ```

## Chạy hằng ngày

Mở hai cửa sổ terminal:

| Thư mục | Lệnh | Mở trình duyệt |
|---|---|---|
| Backend | `npm run pbl6:cloud` | http://127.0.0.1:3100/api/docs |
| Web | `npm run pbl6:start` | http://localhost:4300 |

Mỗi lần `git pull` backend, chạy lại `npm ci` và `npm run build` trước khi mở.

## Tài khoản

| Vai trò | Email | Mật khẩu |
|---|---|---|
| Người mua | buyer1@pbl6.example | giá trị `DEMO_PASSWORD` trong `.env.pbl6-cloud` |
| Nhà cung cấp | vendor001@example.com | giá trị `DEMO_PASSWORD` |
| Quản trị | admin@pbl6.example | giá trị `ADMIN_PASSWORD` |

## Cần nhớ khi dùng chung

- **Dùng xong thì tắt backend** (Ctrl+C). Neon miễn phí có giới hạn giờ chạy mỗi tháng, hết giờ thì cả nhóm không vào được cho đến kỳ sau.
- **Mọi thao tác đều ảnh hưởng dữ liệu chung.** Đặt đơn, duyệt hay xóa gì thì các bạn khác cũng thấy.
- **File mới chỉ nằm trên máy người tạo.** Ảnh hoặc PDF bạn tải lên sẽ không mở được ở máy khác.
- **Thử ký số trọn vẹn trên một máy:** đăng ký chữ ký, ký và ký chốt đều làm trên cùng máy. Mỗi máy có sổ chứng thư riêng, nên không đăng ký lại được chữ ký đã tạo ở máy khác.
- **Việc chạy tự động chậm hơn bản trên máy:** hủy đơn quá hạn, cập nhật công nợ và tạo đơn định kỳ chạy 15 phút một lần, để Neon có lúc nghỉ.
- **Không chạy** lệnh `prisma migrate`, seed hoặc test với database này. Khi code có migration mới, một người thống nhất với nhóm rồi mới áp dụng.

## Lỗi thường gặp

| Thông báo | Cách xử lý |
|---|---|
| `Missing .env.pbl6-cloud...` | Giải nén gói sai chỗ. Các file phải nằm cạnh `package.json` |
| `Cannot find module ... dist/main.js` | Chạy `npm run build` |
| `EADDRINUSE` cổng 3100 | Bản demo khác đang chạy. Tắt nó trước |
| Không kết nối được database | Kiểm tra mạng. Nếu cả nhóm cùng bị, có thể Neon đã hết giờ miễn phí trong tháng |
| Trợ lý AI báo chưa cấu hình | Gói dùng chung không kèm khóa Gemini. Tự tạo khóa, điền `GEMINI_API_KEY` và đổi `ASSISTANT_ENABLED=true` trong `.env.pbl6-cloud` |
| Lỗi 429 khi đăng nhập | Đăng nhập quá nhiều lần, chờ một phút |
