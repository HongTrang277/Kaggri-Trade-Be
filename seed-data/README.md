# Nhập dữ liệu sản phẩm phát triển

Chạy `npm run db:import-products -- seed-data/products.example.json seed-data/vendor-mapping.example.json`.

`vendor-mapping` ánh xạ nhãn do người thu thập đặt sang email tài khoản Vendor duy nhất. Script gọi `VendorEligibilityService.assertCanSell`, bao gồm hiệu lực thỏa thuận; sản phẩm luôn được tạo ở trạng thái DRAFT. `importKey` là khóa ổn định bắt buộc, giúp chạy lại không sinh trùng dữ liệu.

Hỗ trợ JSON và CSV (UTF-8, dòng đầu là tên cột, dấu phẩy, trường có dấu phẩy dùng dấu nháy kép). Tên cột dùng như file JSON mẫu; categorySlug là tên mã dễ đọc, saleUnit dùng KG/BAG/BOX/BUNCH/PIECE. Mapping sử dụng email vì tên hiển thị có thể trùng. Người thu thập không cần UUID/SKU/slug sản phẩm.

Thêm `--dry-run` để chỉ kiểm tra mà không ghi. Mỗi dòng được xác thực trước khi ghi; lỗi báo số dòng, các dòng hợp lệ vẫn được nhập. Mỗi sản phẩm, ảnh và tồn kho được ghi trong một transaction. Chạy lại bỏ qua importKey đã có.

Trường `images` là mảng tên file trong JSON hoặc các tên phân cách bằng `|` trong CSV. File phải nằm ở `seed-data/images/products/` tương đối với file dữ liệu, tối đa 5 ảnh PNG/JPEG, 5 MB/ảnh. Script xác thực nội dung, chặn đường dẫn ra ngoài thư mục kể cả symlink, không tải URL từ Internet.

Các trường mở rộng được hỗ trợ: originDistrict, variety, grade, packagingDescription, storageCondition, shelfLifeDays, certificationClaims, attributes. Chứng nhận là tuyên bố chưa xác minh. File mẫu chỉ có dữ liệu hư cấu; thay mapping bằng tài khoản Vendor có thật đã hoàn tất onboarding và ký thỏa thuận trước khi chạy.
