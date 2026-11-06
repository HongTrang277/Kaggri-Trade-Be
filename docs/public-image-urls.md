# Ảnh sản phẩm từ URL và ảnh upload

`ProductImage.storageKey` hỗ trợ hai dạng: khóa file tương đối trên backend hoặc URL HTTP(S).
API catalog trả URL nguồn trực tiếp với ảnh ngoài; URL API ảnh cũ trả redirect 302.
Ảnh upload local vẫn được API đọc và trả binary. Giấy tờ, chữ ký, PDF không đổi.

## Migration

Migration `20261107000000_public_image_urls` bổ sung logo/cover Vendor và mở rộng
độ dài khóa ảnh. Trên database được phép cập nhật, chạy:

```sh
npm run db:migrate:deploy
npm run prisma:generate
npm run build
```

Migration dùng `ADD COLUMN IF NOT EXISTS` nên cũng chạy được trên database từng
được cập nhật bởi script SQL cũ. `node scripts/migrate_public_urls.mjs` chỉ còn là
entrypoint tương thích gọi Prisma migrate deploy, không chạy ALTER TABLE riêng.
Lệnh này áp dụng toàn bộ migration đang chờ của repository.

## Chuyển ảnh demo từ JSON

```sh
node scripts/update_public_images.mjs
```

Mặc định đọc `.env.demo`; có thể chọn file khác bằng `DOTENV_CONFIG_PATH`.
Script chỉ chấp nhận `NODE_ENV=development`, `DEMO_FIXTURES_ENABLED=true` và database
`kaggri_dev_demo`. Không chạy script lên database chính/production.

- Vendor được đối chiếu email và tên fixture `[DEMO] VNDxxx`.
- Mỗi sản phẩm được cập nhật trong một transaction.
- Ưu tiên `publishedRevision`; chỉ chọn revision mới nhất nếu chưa có bản công khai.
- Nếu revision chứa ảnh khác placeholder demo hoặc URL trong JSON, bỏ qua cả revision
  để giữ ảnh Vendor đã upload. Draft mới hơn không bị sửa khi đã có bản công khai.
- Chạy lại không tạo ảnh trùng; giữ ID ảnh nếu có thể.
- URL chỉ bỏ tham số `utm_*`, giữ các tham số có thể cần cho việc tải ảnh.

Với ảnh ngoài, `sizeBytes=0` nghĩa là chưa tải file để đo kích thước,
`mimeType=application/octet-stream` nghĩa là chưa xác minh định dạng và `sha256Hash`
là hash URL đã chuẩn hóa, không phải hash nội dung file. Metadata cũ của placeholder
được thay cùng URL; không thể dùng metadata này làm bằng chứng nội dung ảnh ngoài.
Script không tải hay xác nhận URL còn hoạt động.

`npm run demo:populate -- --images-only` chỉ khôi phục placeholder local; bỏ qua URL
ngoài kể cả khi bản ghi cũ vẫn còn hash placeholder.

## Kiểm tra không ghi database

```sh
npm test
npm run test:public-images
npm run typecheck
npm run lint
```

`test:public-images` build trước rồi chạy test HTTP cho redirect/local với interceptor
thực tế và test script bằng database giả lập. Không chạy migrate/import database thật.
