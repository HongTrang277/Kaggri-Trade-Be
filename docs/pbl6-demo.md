# Kaggri Trade – Demo bảo vệ PBL6

## Khởi động

Yêu cầu Node.js 22.22 trở lên, dependencies đã cài và PostgreSQL có `initdb`, `pg_ctl` trong PATH.

Tại thư mục `kaggri-Trade-Be`, chạy lần đầu:

```powershell
npm run pbl6:setup
npm run pbl6:start
```

Sau đó mở terminal khác tại thư mục `Kaggri-Trade-Fe`:

```powershell
npm run pbl6:start
```

- Giao diện: http://localhost:4300
- Swagger: http://127.0.0.1:3100/api/docs
- Database riêng: `kaggri_pbl6_demo`, PostgreSQL cổng 55436, dữ liệu trong `storage/pbl6/postgres`.
- Mật khẩu demo chung được tạo tự động và lưu tại biến `DEMO_PASSWORD` trong `.env.pbl6-demo` của backend. File này được gitignore.
- Các giao dịch demo dùng MOCK. Phí vận chuyển tính theo nhóm nhà cung cấp, xuất xứ, tỉnh giao và số kg. Giá vận chuyển demo có thể được cấu hình qua biến môi trường.

## Tài khoản và kịch bản

| Vai trò | Email | Trang bắt đầu |
| --- | --- | --- |
| Buyer | buyer1@pbl6.example | /buyer/catalog |
| Vendor | vendor001@example.com | /vendor/dashboard |
| Admin | admin@pbl6.example | /admin/dashboard |

1. Buyer lọc bảng giá theo danh mục, xuất xứ và nhà cung cấp; chọn mặt hàng còn đủ tồn và số lượng tối thiểu.
2. Đặt đơn có mặt hàng từ hai Vendor, điền địa chỉ giao, xem báo giá và hoàn tất thanh toán mô phỏng.
3. Vendor mở đơn của mình, chuẩn bị hàng, đánh dấu sẵn sàng giao, nhập mã vận đơn, giao hàng và đánh dấu đã giao. Buyer xác nhận đã nhận. Kiểm tra tồn kho và dashboard.
4. Với buyer1 và vendor001, tài khoản tín dụng được cấp hạn mức 20 triệu VND và tỷ lệ trả trước tối thiểu 30%. Theo dữ liệu seed ban đầu, chọn 280 kg rau muống (18.000 VND/kg) và 160 kg cà chua (31.000 VND/kg) của vendor001 để tạo giỏ 10 triệu VND tiền hàng. Kiểm tra lại tồn kho trước khi đặt. Chọn trả trước một phần, thanh toán mô phỏng 3 triệu VND tiền hàng cộng phí vận chuyển. Vendor xử lý và Buyer nhận hàng để ghi nhận 7 triệu VND công nợ.
5. Buyer vào Công nợ, xem số tiền và kỳ hạn, xem trước phân bổ và thanh toán mô phỏng một phần hoặc toàn bộ. Kiểm tra số dư, lịch sử và dashboard của Vendor/Admin.
6. Vendor tạo sản phẩm mới, điền giá, đơn vị, số lượng tối thiểu, xuất xứ và ảnh, rồi gửi duyệt. Admin xem hồ sơ ảnh và duyệt. Buyer tìm sản phẩm đã công bố.
7. Ký số: đăng nhập vendor001, mở Đối soát hoặc Ký tài liệu, đăng ký chữ ký số (đặt PIN) rồi ký. Đăng nhập Admin, mở Ký tài liệu, nhập mật khẩu để ký chốt. Tải PDF về, thử lại ở trang Kiểm tra tài liệu. Chi tiết: [digital-signatures.md](digital-signatures.md).
8. Trên catalog, kiểm tra sản phẩm hết hàng/đặt trước, ngăn mua vượt tồn và yêu cầu tối thiểu.

Dữ liệu seed bao gồm 20 Buyer, 15 Vendor, 2 Admin, 120 sản phẩm, 150 đơn hàng mẫu, 20 tài khoản tín dụng và các trường hợp thanh toán một phần, hoàn tiền, hết hàng, đặt trước. Thao tác demo tiếp tục phát sinh giao dịch thật trong database riêng. Ngày giao dịch mẫu lịch sử được phân bổ trong 90 ngày. Giá và tồn kho có thể thay đổi khi trình diễn.

## Kiểm tra

```powershell
# Backend (demo server đang chạy)
npm run pbl6:smoke
npm run typecheck
npm run lint
npm run build
npm test

# Frontend
npm test -- --watch=false
```

Script smoke tạo và hoàn tất thêm một đơn nhiều nhà cung cấp trên database demo, kiểm tra idempotency và phân quyền. Script setup có thể chạy lại để bổ sung dữ liệu seed còn thiếu. Các module quản lý có dữ liệu mô phỏng cũ nằm ngoài luồng trình diễn chính đã được giảm bớt trên menu. Chi phí giao vận và thanh toán trong bản demo là mô phỏng.

## Chuẩn bị Data V2

Sau `pbl6:setup`, giữ PostgreSQL demo hoạt động và chạy các lệnh sau tại Backend:

```powershell
npm run pbl6:v2:backup
npm run pbl6:v2:migrate
npm run pbl6:v2:seed
npm run pbl6:v2:prices
python -m pip install -r forecasting/requirements.txt
npm run pbl6:v2:dataset
npm run pbl6:v2:validate
npm run ai01:run
```

Các script V2 sử dụng database PBL6 riêng. Dữ liệu 156 tuần và kết quả huấn luyện được tạo tại máy, từ mã nguồn và dữ liệu seed trong repo. Sau khi hoàn tất, khởi động lại Backend nếu cần.

## AI-01 và AI-03

Mô hình nhu cầu và các tệp dự báo có thể tái tạo từ DB PBL6. Sau khi chuẩn bị Data V2 và cài thư viện trong `forecasting/requirements.txt`, chạy `npm run ai01:run` để dựng dữ liệu thực nghiệm, huấn luyện, đánh giá và công bố kết quả.

Trợ lý sử dụng Gemini 3.1 Flash-Lite. Cấu hình `ASSISTANT_ENABLED=true`, `GEMINI_API_KEY` và `GEMINI_MODEL=gemini-3.1-flash-lite` trong file môi trường Backend cục bộ. Key chỉ được lưu tại máy.

