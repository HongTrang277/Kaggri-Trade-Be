# Dataset thực nghiệm – nguồn gốc, cơ chế sinh, giả định và hạn chế

> **Đây là dữ liệu MÔ PHỎNG.** Chỉ dùng để kiểm chứng tính khả thi của phương pháp. Kết quả trên dataset này
> không đại diện cho hiệu quả trên dữ liệu thực của Kaggri hay thị trường nông sản.

## 1. Hiện trạng dữ liệu Kaggri (khảo sát BE `c3dc8a7`, FE `52b7b84`)

| Nhóm dữ liệu | Có trong schema/seed | Dùng trong dự báo |
|---|---|---|
| Vendor (`vendor_profiles`, `vendor_applications.province`, `businessType`) | Có; seed 50 Vendor ở 5 tỉnh | Dùng trực tiếp (định danh, loại hình, tỉnh = khu vực kho) |
| Danh mục (`categories`) | 9 danh mục | Dùng trực tiếp (nhóm nông sản) |
| Sản phẩm, đơn vị, MOQ, giá (`products`, `product_revisions`) | 285 sản phẩm; `saleUnit` KG/BOX/BUNCH/PIECE | Dùng trực tiếp; chỉ 250 sản phẩm **KG** được quy đổi kg |
| Tồn kho (`product_inventories.onHand/reserved`, `inventory_adjustments`) | Có (chỉ trạng thái hiện tại + nhật ký điều chỉnh) | Seed `currentStock` làm tồn đầu kỳ; lịch sử tồn kho phải mô phỏng |
| Đơn hàng (`parent_orders`, `vendor_orders`, `order_items`, `order_status_history`) | Có schema, **chưa có lịch sử giao dịch** | Cần mô phỏng; adapter chuyển đổi đã viết sẵn |
| Đặt trước (`checkoutType = PREORDER`, `preorderLeadDays`) | Có | Mô phỏng tỷ trọng đặt trước theo cờ `preorderEnabled` |
| Đơn định kỳ | Chỉ mock ở FE (`VendorSubscriptionProposal`) | Mô phỏng (`order_type = RECURRING`) |
| Kế hoạch cung ứng | Chỉ mock ở FE (`HarvestPlan`: ngày thu hoạch, sản lượng, độ chắc chắn high/medium/estimated) | Mô phỏng bám theo cấu trúc `HarvestPlan`, thêm phiên bản & thời điểm |
| Kho hàng, khu vực giao hàng, phạm vi vận chuyển | **Không có bảng**; phí ship demo cố định | Kho = tỉnh của Vendor; khu vực giao suy ra từ `deliveryAddressSnapshot.province`; phạm vi phục vụ mô phỏng |
| Giá theo bậc số lượng, lịch sử giá | Không có bảng riêng (giá nằm trong revision) | Lịch sử giá mô phỏng (tương ứng chuỗi revision được duyệt) |
| Thống kê/dự báo có sẵn | Chỉ dự báo dòng tiền công nợ (FE admin reports) | Không tái sử dụng |

Ràng buộc nghiệp vụ ảnh hưởng dự báo: MOQ (đơn ≥ MOQ), đơn vị bán không quy đổi được (BOX/BUNCH/PIECE),
checkout từ chối khi thiếu hàng (nhu cầu bị kiểm duyệt), `reservedQuantity` giữ hàng cho đơn đã đặt.

## 2. Định danh tương thích Kaggri

- `vendor_id` = uuid5(namespace cố định, email Vendor trong `vendor-mapping.json`) → nối DB thật qua `users.email`.
- `product_id` = uuid5(`importKey`) → nối DB thật qua cột `products.importKey` (UNIQUE).
- `category_slug` = `categories.slug`; `delivery_region` ∈ {MIEN_BAC, MIEN_TRUNG (gồm Tây Nguyên), MIEN_NAM}.
- Không ghi bất kỳ dữ liệu nào vào DB hay vào `seed-data/` (chỉ đọc). Dữ liệu thực nghiệm nằm riêng ở `forecasting/data/simulated/`.

## 3. Các bảng (tuần 0 = thứ Hai 04/12/2023; lịch sử tuần 0–155, đến tuần 23/11/2026)

| Bảng | Số dòng | Nội dung / thời điểm phát sinh |
|---|---:|---|
| `dim_vendors.csv` | 50 | Vendor, loại hình, tỉnh kho, tuần gia nhập |
| `dim_products.csv` | 285 | Sản phẩm seed + `kg_per_sale_unit`, `in_forecast_scope`, `exclusion_reason` |
| `dim_categories.csv`, `dim_calendar.csv` | 9, 164 | Danh mục (hư hỏng/hệ số còn lại), lịch tuần, Tết, ngày lễ |
| `vendor_service_areas.csv` | 161 | Vendor × nhóm × khu vực giao hợp lệ, `valid_from_week` |
| `fact_order_book.parquet` | 65.188 | Đơn gộp theo (sản phẩm, khu vực, **created_week**, **target_week**, loại, trạng thái, **cancelled_week**) |
| `fact_demand_weekly.parquet` | 60.049 | Nhu cầu yêu cầu / đã đáp ứng / bị từ chối, số đơn, cờ hết hàng, giá |
| `fact_inventory_weekly.parquet` | 30.389 | Tồn đầu, nhập, bán, hư hao, tồn cuối theo sản phẩm |
| `fact_price_history.parquet` | 4.770 | Giá hiệu lực (`effective_week`) và thời điểm công bố (`created_week`) |
| `fact_supply_plan_versions.parquet` | 19.876 | Kế hoạch cung ứng có phiên bản: `created_week`, `planned_week`, sản lượng, độ chắc chắn, ACTIVE/CANCELLED |
| `fact_supply_receipts.parquet` | 18.669 | Hàng nhập thực tế theo tuần, gắn `plan_id` hoặc UNPLANNED |

Mọi bảng chỉ chứa sự kiện có thời điểm phát sinh ≤ tuần 155. Thế giới mô phỏng chạy thêm 12 tuần để sinh các
kế hoạch/đơn đặt trước đã tạo trước mốc dự báo cho các tuần tương lai, nhưng **thực tế tương lai không được lưu**.

## 4. Cơ chế sinh dữ liệu (`kaggri_forecast/simulate.py`, seed = 20261128)

**Vendor**: quy mô log-normal × hệ số loại hình (DN 1,6; HTX 1,25; hộ KD 0,8; cá nhân 0,6); tăng trưởng
riêng N(12%, 15%)/năm; 35 Vendor hoạt động từ đầu, 8 gia nhập tuần 30–110, 4 gia nhập tuần 122–143,
3 gia nhập tuần 148–153 (khởi đầu lạnh).

**Phạm vi phục vụ**: luôn phục vụ khu vực sở tại; khu vực lân cận với xác suất 45% (hàng tươi) / 70% (hàng khô),
khu vực xa 10% / 45%; 20% khu vực ngoài sở tại mở rộng muộn (tạo chuỗi mới giữa kỳ).

**Nhu cầu tiềm ẩn** (sản phẩm × khu vực × tuần) = mức cơ sở (neo theo `currentStock` của seed) × mùa vụ
theo nhóm (cosin, biên độ/đỉnh riêng) × hiệu ứng Tết (tăng 4 tuần trước Tết, giảm mạnh tuần Tết) × ngày lễ ×
xu hướng Vendor × giai đoạn khởi động × co giãn giá (−0,5 đến −1,1) × nhiễu AR(1) riêng × cú sốc chung
(nhóm × khu vực) × sự kiện giảm cầu của Vendor (2–5 tuần) × đột biến đơn lớn (×2–4).

**Đơn hàng**: số đơn ~ Poisson với hệ số gamma (phân tán vượt); kích thước đơn = MOQ × (1 + log-normal) ≥ MOQ.
Đơn chia thành giao ngay (IN_STOCK) và đặt trước/định kỳ (tạo trước 1–4 tuần; tỷ trọng theo nhóm và cờ
`preorderEnabled`); thêm ~7% đơn đặt trước bị hủy với tuần hủy cụ thể. Phần lớn chuỗi có tuần không phát sinh
giao dịch (14,5% tuần bằng 0; nông sản khô ~40%).

**Thiếu hàng & kiểm duyệt nhu cầu**: đáp ứng ở cấp sản phẩm, ưu tiên đơn đã cam kết; phần thiếu bị từ chối
(`rejected_qty_kg`). Tuần sau khi bị từ chối, đơn giao ngay giảm còn 55% (Buyer thấy hết hàng) – nhu cầu quan
sát khi thiếu hàng thấp hơn nhu cầu tiềm ẩn. Tỷ lệ từ chối: 6–11% hàng khô, ~22% hàng tươi.

**Kế hoạch cung ứng**: chu kỳ khai báo theo nhóm (rau/nấm 1 tuần, trái cây 2, gia vị/trà 3, gạo/khô/phụ phẩm 4);
tạo trước 1–2 tuần (chu kỳ 1 tuần) hoặc 2–6 tuần; 5% chu kỳ không khai báo. Sản lượng = nhu cầu kỳ vọng
(Vendor không biết cú sốc) × hệ số dự phòng của Vendor (~1,22) × mùa vụ cung (hàng khô) − điều chỉnh theo tồn kho.
25% kế hoạch được sửa (sản lượng, có thể lùi tuần), 4% bị hủy – mỗi lần sửa là một phiên bản có `created_week`.

**Thực hiện kế hoạch**: thất bại hoàn toàn với xác suất theo nhóm × Vendor; tỷ lệ sản lượng = trung bình theo
độ chắc chắn (0,97/0,88/0,72) × hệ số nhóm × độ tin cậy Vendor × cú sốc thời tiết chung (nhóm × tỉnh, AR(1) +
sự kiện xấu 2–3 tuần) × nhiễu riêng; lệch thời gian −1…+4 tuần theo phân phối riêng của Vendor (+1 tuần quanh
Tết với xác suất 50%); 20% kế hoạch giao tách 2 đợt (60/40). 30% Vendor có thêm hàng nhập ngoài kế hoạch.

**Tồn kho**: tồn cuối = (tồn đầu + nhập − bán) × hệ số còn lại theo nhóm (rau 0,6; nấm 0,55; trái cây 0,7; hàng khô ≥ 0,97).

## 5. Kiểm tra nhất quán (tự động trong `validation.py` và unit test)

Sổ đơn = nhu cầu tuần (khớp tuyệt đối); bán ≤ yêu cầu; cân bằng dòng tồn kho; tồn kho không âm; bán = đã đáp ứng;
kích thước đơn ≥ MOQ; chỉ sản phẩm KG; mọi thời điểm phát sinh ≤ tuần 155; đơn tạo ≤ tuần giao; hàng nhập sau
khi tạo kế hoạch; phiên bản kế hoạch tăng dần theo thời gian; sinh lại với cùng seed cho hash giống hệt.

## 6. Hạn chế của dataset

- Toàn bộ quy luật là giả định của nhóm thực hiện; tham số không được hiệu chỉnh theo dữ liệu thực.
- Mô hình không đọc tham số sinh dữ liệu, nhưng cấu trúc dữ liệu (ví dụ: mùa vụ dạng cosin, Poisson) có thể
  thuận lợi cho mô hình dựa trên đặc trưng hơn so với dữ liệu thực nhiều nhiễu cấu trúc.
- Hệ số còn lại theo nhóm (`carry_rate`) được dùng chung cho sinh dữ liệu và bước cân đối tồn kho (đại diện cho
  thông tin hạn sử dụng mà nghiệp vụ biết trước) → cân đối tồn kho trên dữ liệu mô phỏng có lợi thế so với thực tế.
- Sản phẩm BOX/BUNCH/PIECE (35 sản phẩm, gồm toàn bộ nhóm Hoa và cây trồng) bị loại vì không có khối lượng tịnh.
- Không mô phỏng giá bậc thang, phí vận chuyển theo khu vực, khuyến mãi, đối thủ cạnh tranh ngoài sàn.
- Nhu cầu bị chặn khi hết hàng được mô phỏng đơn giản (hệ số 0,55); dữ liệu thật cần log giỏ hàng/checkout thất bại.
