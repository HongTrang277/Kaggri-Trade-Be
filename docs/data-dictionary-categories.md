# Danh mục và tập giá trị dữ liệu Kaggri Trade

Ngày lập: 06/11/2026. Phạm vi: dữ liệu Vendor, sản phẩm và trạng thái nghiệp vụ Module 1–3; đối chiếu bộ 50 Vendor, 285 sản phẩm và code hiện tại.

Tài liệu phân biệt ba loại:

- **Danh mục quản trị:** lưu trong database, Admin có thể tạo hoặc chỉnh sửa.
- **Giá trị cố định (enum):** được định nghĩa trong code/schema; muốn bổ sung phải thay đổi backend và có thể cần migration.
- **Trường nhập tự do:** hiện chưa có bảng danh mục hoặc enum kiểm soát giá trị.

Các giá trị trong bộ dữ liệu demo không mặc nhiên là danh sách đầy đủ hoặc dữ liệu đã được xác minh.

## 1. Danh mục sản phẩm

Trường API/model: `categoryId`. Trường file import: `categorySlug`. Model quản lý: `Category`.

Đây là danh mục quản trị trong DB. Bộ dữ liệu chuẩn hóa đề xuất 9 mục dưới đây; việc có trong file không đồng nghĩa đã được tạo trong database.

| Tên hiển thị | Mã danh mục (slug) | Nguồn |
|---|---|---|
| Rau củ | `vegetables` | Danh mục MVP ban đầu |
| Trái cây | `fruits` | Danh mục MVP ban đầu |
| Gạo và ngũ cốc | `rice-grains` | Danh mục MVP ban đầu |
| Nấm | `mushrooms` | Danh mục MVP ban đầu |
| Gia vị | `spices` | Danh mục MVP ban đầu |
| Nông sản khô | `dried-agricultural-products` | Danh mục MVP ban đầu |
| Hoa và cây trồng | `flowers-plants` | Bổ sung cho dataset |
| Trà và cà phê | `tea-coffee` | Bổ sung cho dataset |
| Phụ phẩm nông nghiệp | `agricultural-byproducts` | Bổ sung cho dataset |

Quy tắc: slug duy nhất; có thứ tự hiển thị và trạng thái active/inactive. Không xóa cứng danh mục đã được sản phẩm tham chiếu. Danh mục inactive không được dùng để gửi duyệt sản phẩm mới và sản phẩm thuộc danh mục đó không xuất hiện trong catalog công khai.

## 2. Loại hình Vendor

Trường: `businessType`. Enum: `VendorBusinessType`. Đây là tập giá trị cố định.

| Nhãn tiếng Việt | Giá trị backend | Nhãn trong dữ liệu nguồn |
|---|---|---|
| Cá nhân sản xuất | `INDIVIDUAL_PRODUCER` | Cá nhân sản xuất |
| Hộ kinh doanh | `HOUSEHOLD_BUSINESS` | Hộ kinh doanh |
| Hợp tác xã | `COOPERATIVE` | HTX |
| Doanh nghiệp | `ENTERPRISE` | Doanh nghiệp |

Loại hình ảnh hưởng đến các trường và tài liệu bắt buộc khi submit onboarding. Không đổi loại hình chỉ để bỏ qua yêu cầu hồ sơ.

## 3. Đơn vị bán

Trường: `saleUnit`. Enum: `SaleUnit`. Đây là tập giá trị cố định.

| Nhãn hiển thị | Giá trị backend | Giá trị nguồn được chuyển đổi | Quy tắc số lượng |
|---|---|---|---|
| Kilogram | `KG` | kg | Cho phép số lẻ, tối đa 3 chữ số thập phân trong DTO |
| Bao/túi | `BAG` | Chưa có trong dataset hiện tại | Số nguyên |
| Hộp/thùng | `BOX` | thùng | Số nguyên |
| Bó | `BUNCH` | bó | Số nguyên |
| Cái/cây/chậu | `PIECE` | cây, chậu | Số nguyên |

Giá `unitPriceVnd`, MOQ và tồn kho đều tính theo đơn vị bán. Ví dụ: saleUnit=KG, giá=32000, MOQ=5 nghĩa là 32.000 VND/kg và mua tối thiểu 5 kg.

`packagingDescription` là mô tả đóng gói, không thay thế đơn vị bán. Bán theo kg nhưng đóng túi 500 g hoặc bao 50 kg vẫn có thể hợp lệ. Backend chưa tự chuyển đổi giữa kg, bao, thùng, bó và cái. Đơn vị nguồn cây/chậu được giữ trong `attributes.originalSaleUnit` khi chuyển thành PIECE.

## 4. Các trường phân loại chưa có danh mục quản trị riêng

| Trường | Ý nghĩa | Giá trị đang có trong dataset | Cơ chế hiện tại |
|---|---|---|---|
| `grade` | Phân hạng sản phẩm | Loại 1, Loại 2 hoặc không có | Chuỗi tùy chọn, chưa có enum |
| `province` | Tỉnh/thành của Vendor | Hà Nội, Đà Nẵng, Đắk Lắk, Lâm Đồng, Cần Thơ | Chuỗi tùy chọn trong DTO hồ sơ nháp |
| `originProvince` | Tỉnh/thành xuất xứ sản phẩm | Theo thông tin nguồn | Chuỗi tùy chọn, chưa có bảng địa phương |
| `district` | Địa phương cấp quận/huyện theo schema hiện tại | Chưa được chuẩn hóa trong dataset | Chuỗi trong hồ sơ Vendor; bước submit hiện yêu cầu |
| `originDistrict` | Địa phương xuất xứ sản phẩm theo schema hiện tại | Chưa được chuẩn hóa trong dataset | Chuỗi tùy chọn |
| `variety` | Giống/chủng loại | Tùy từng sản phẩm | Chuỗi tùy chọn |
| `certificationClaims` | Tuyên bố chứng nhận chưa xác minh | Không có trong dữ liệu prepared hiện tại | JSON tùy chọn, không phải badge chứng nhận |
| `preorderEnabled` | Hỗ trợ đặt trước | Có / Không | Boolean `true` / `false`, không phải danh mục DB |

Năm tỉnh trong dataset chỉ là tập dữ liệu demo, không phải danh mục địa phương đầy đủ. Tỉnh của Vendor và tỉnh xuất xứ sản phẩm là hai thông tin độc lập. Không dùng khu vực sản xuất giả lập để tự điền `district`.

Các trường mô tả như `packagingDescription`, `storageCondition`, `description`, `businessDescription` vẫn là văn bản tự do. Hạn sử dụng nguồn dạng khoảng hoặc cây sống lâu năm được giữ trong `attributes.shelfLifeDescription`; không tự suy diễn thành số ngày.

## 5. Nhóm hàng chi tiết của dữ liệu nguồn

Trường nguồn: `products[].category` và `vendors[].agricultural_product_groups`. Hiện có 29 nhóm, chưa được triển khai thành cây danh mục con trong DB.

| Nhóm tổng quát để đọc tài liệu | Các giá trị nguồn |
|---|---|
| Rau/củ | Rau ăn lá, Rau củ, Gừng, Khoai lang, Khoai tây, Sắn |
| Trái cây | Trái cây nhiệt đới, Trái cây theo mùa |
| Ngũ cốc/hạt | Gạo, Lúa, Đậu, Mè |
| Nấm | Nấm bào ngư, Nấm rơm, Nấm linh chi |
| Gia vị | Rau gia vị, Hồ tiêu, Quế, Hồi |
| Trà/cà phê | Cà phê nhân, Cà phê rang xay, Chè xanh, Chè khô, Trà thảo mộc |
| Khác | Hạt điều, Phụ phẩm lúa gạo, Hoa cắt cành, Cây giống, Cây cảnh |

Các nhãn ở cột đầu chỉ phục vụ trình bày, không phải enum hoặc danh mục bổ sung trong database.

Quy tắc ánh xạ sang 9 danh mục:

- Chè và cà phê thuộc `tea-coffee`, bao gồm chè búp tươi; không mặc định toàn bộ là nông sản khô.
- Gừng, sắn, khoai lang hoặc khoai tây có tên chứa khô/sấy/bột được đưa vào `dried-agricultural-products` theo quy tắc chuyển đổi hiện tại.
- Gừng, sắn và khoai còn lại thuộc `vegetables`.
- Phụ phẩm lúa gạo thuộc `agricultural-byproducts`, tách khỏi nhóm ngũ cốc thực phẩm.
- Hoa cắt cành, cây giống và cây cảnh thuộc `flowers-plants`.
- Hạt điều thuộc `dried-agricultural-products`.

Quy tắc xét tên là quy tắc hỗ trợ chuyển đổi dataset hiện có, chưa phải bộ phân loại tự động cho mọi sản phẩm tương lai. Giá trị nguồn được giữ trong `attributes.originalCategory`.

## 6. Trạng thái nghiệp vụ

Các trường dưới đây là enum hoặc giá trị được hệ thống tính toán. Không nhập tùy ý để bỏ qua luồng duyệt.

| Đối tượng/trường | Tập giá trị | Ý nghĩa ngắn |
|---|---|---|
| Tài khoản — `AccountStatus` | `ACTIVE`, `ONBOARDING_REQUIRED`, `PENDING_REVIEW`, `SUSPENDED` | Hoạt động, cần onboarding, chờ duyệt, đình chỉ |
| Duyệt Vendor — `VendorApprovalStatus` | `NOT_SUBMITTED`, `PENDING_REVIEW`, `APPROVED`, `REJECTED`, `SUSPENDED` | Trạng thái xét duyệt Vendor |
| Hồ sơ onboarding — `VendorApplicationStatus` | `DRAFT`, `PENDING_REVIEW`, `NEEDS_INFORMATION`, `APPROVED`, `REJECTED` | Nháp, chờ duyệt, cần bổ sung, duyệt, từ chối |
| Thỏa thuận — `VendorAgreementStatus` | `PENDING_VENDOR_SIGNATURE`, `PENDING_PLATFORM_SIGNATURE`, `SIGNED`, `EXPIRED`, `CANCELLED` | Chờ Vendor ký, chờ nền tảng ký, đã ký, hết hạn, hủy |
| Revision sản phẩm — `ProductRevisionStatus` | `DRAFT`, `PENDING_REVIEW`, `NEEDS_CHANGES`, `APPROVED`, `REJECTED` | Nháp, chờ duyệt, cần sửa, duyệt, từ chối |
| Hiển thị — `ProductVisibility` | `ACTIVE`, `HIDDEN`, `ARCHIVED` | Hoạt động, ẩn, lưu trữ |
| Quyết định duyệt sản phẩm — `ProductReviewDecision` | `APPROVE`, `NEEDS_CHANGES`, `REJECT` | Duyệt, yêu cầu sửa, từ chối |
| Khả dụng tồn kho | `IN_STOCK`, `PREORDER_AVAILABLE`, `OUT_OF_STOCK` | Giá trị tính từ tồn kho/preorder, không phải trường được Vendor tự đặt |

ACTIVE của tài khoản hoặc sản phẩm không tự thay thế điều kiện hồ sơ Vendor đã duyệt, thỏa thuận đã ký còn hiệu lực và revision sản phẩm đã duyệt.

## 7. Các quyết định cần chốt để quản trị dữ liệu

| Nội dung | Hiện trạng | Điểm cần quyết định |
|---|---|---|
| Danh mục sản phẩm | 9 danh mục đề xuất, 29 nhóm nguồn | Giữ danh mục phẳng hay cần danh mục con trong giai đoạn sau? |
| Đơn vị bán | 5 enum | Có cần tách cây/chậu và hộp/thùng để hiển thị rõ hơn? |
| Phân hạng | Văn bản tự do | Dùng danh sách chung hay theo nhóm sản phẩm? Loại 1/2 có tiêu chí gì? |
| Địa phương | Văn bản tự do | Chọn nguồn/mã địa phương chuẩn và cập nhật schema/UI tương ứng trước khi làm dropdown |
| Giống | Văn bản tự do | Có cần danh mục giống theo sản phẩm hay tiếp tục nhập tự do? |
| Chứng nhận | Chỉ lưu claim chưa xác minh | Cần quy trình kiểm chứng riêng trước khi hiển thị badge chính thức |

## 8. Nguồn đối chiếu trong repo

- `prisma/schema.prisma`: model và enum database.
- `src/modules/products/collected-data.ts`: danh mục đề xuất và quy tắc chuyển đổi dataset.
- `seed-data/prepared/categories.json`: danh sách 9 danh mục đã sinh.
- `seed-data/prepared/vendors.json`, `products.json`: dữ liệu demo chuẩn hóa.
- `seed-data/README.md`: cách chuẩn bị và nhập dữ liệu.

Tài liệu ghi nhận hiện trạng tại ngày lập. Khi thay đổi schema hoặc mapping, cần cập nhật cả tài liệu và dữ liệu prepared để tránh lệch tập giá trị.
