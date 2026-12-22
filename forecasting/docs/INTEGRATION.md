# Phương án tích hợp vào Backend và Frontend (giai đoạn tiếp theo)

Giai đoạn hiện tại **chưa** tạo migration, API hay giao diện. Tài liệu này mô tả cách nối phân hệ Python với
NestJS/Prisma và Angular mà không phải sửa lõi mô hình.

## 1. Dữ liệu vào (đọc từ DB vận hành, read-only)

| Bảng Prisma | Chuyển đổi (`kaggri_forecast/kaggri_adapter.py`) |
|---|---|
| `parent_orders`, `vendor_orders`, `order_items`, `order_status_history`, `product_revisions`, `products` | `orders_to_order_book()` → `fact_order_book` (kg, khu vực giao, created/target/cancelled week) |
| `product_revisions` (APPROVED) | `revisions_to_price_history()` → `fact_price_history` |
| `product_inventories` | `inventory_snapshot()` → tồn kho kg (on_hand dùng cho cân đối; reserved đã nằm trong cam kết) |
| **Cần bổ sung**: `supply_plans` + `supply_plan_versions` | Lưu kế hoạch thu hoạch/cung ứng có phiên bản (map từ `HarvestPlan` FE) |
| **Cần bổ sung**: `goods_receipts` (hoặc suy từ `inventory_adjustments` có lý do NHAP_HANG + `plan_id`) | Sản lượng cung ứng thực tế theo kế hoạch |
| **Nên bổ sung**: `vendor_service_areas`, `vendor_warehouses` | Phạm vi giao và kho thực (hiện dùng tỉnh hồ sơ) |

Đề xuất Prisma cho kế hoạch cung ứng (tối thiểu để không rò rỉ thông tin khi dự báo):

```prisma
model SupplyPlan {
  id         String   @id @default(uuid()) @db.Uuid
  vendorId   String   @db.Uuid
  productId  String   @db.Uuid
  createdAt  DateTime @default(now()) @db.Timestamptz(3)
  versions   SupplyPlanVersion[]
  @@map("supply_plans")
}
model SupplyPlanVersion {               // mỗi lần sửa = một dòng mới, KHÔNG ghi đè
  id            String   @id @default(uuid()) @db.Uuid
  planId        String   @db.Uuid
  version       Int
  plannedDate   DateTime @db.Date      // ngày dự kiến thu hoạch/nhập kho (HarvestPlan.harvestDate)
  plannedQty    Decimal  @db.Decimal(18, 3)   // theo saleUnit; quy đổi kg khi saleUnit = KG
  confidence    String   @db.VarChar(16)      // high | medium | estimated
  status        String   @db.VarChar(16)      // ACTIVE | CANCELLED
  createdAt     DateTime @default(now()) @db.Timestamptz(3)   // thời điểm biết thông tin
  @@unique([planId, version])
  @@map("supply_plan_versions")
}
```

## 2. Dữ liệu ra (đã có dạng CSV trong `outputs/<mode>/forecasts/`, sẵn sàng nạp vào bảng)

| File | Khóa truy vấn | Đối tượng xem |
|---|---|---|
| `demand_forecast_next_4_weeks.csv` | run_id, vendor_id, category_slug, delivery_region, target_week, horizon_weeks, forecast_origin_week | Vendor (chỉ dòng của mình), Admin |
| `supply_forecast_next_4_weeks.csv` | run_id, vendor_id, category_slug, warehouse_province, target_week, horizon_weeks | Vendor (của mình), Admin |
| `vendor_balance_next_4_weeks.csv` | run_id, vendor_id, category_slug, h | Vendor (của mình), Admin |
| `marketplace_demand/supply/balance_*.csv` | run_id, aggregation_level, category_slug, region/warehouse, h | Admin; Vendor chỉ xem dòng `publishable_to_vendors = true` (≥ 3 Vendor) |

Đề xuất bảng `forecast_runs(id, mode, model_version, origin_week, generated_at, config_json, metrics_json)` và
`demand_forecasts`, `supply_forecasts`, `supply_demand_balances`, `marketplace_forecasts` với cột như CSV;
index `(vendor_id, run_id)` và `(run_id, aggregation_level, category_slug)`.

## 3. Phân quyền (dựa trên cấu trúc đầu ra, chưa triển khai)

- **Vendor**: lọc `vendor_id = vendor_profiles.id` của tài khoản đăng nhập trên các bảng chi tiết; bảng toàn sàn chỉ
  trả về dòng `publishable_to_vendors = true` và chỉ các cột tổng hợp (không có `n_vendors` khi < ngưỡng).
- **Admin**: toàn bộ; các cột trạng thái (`forecast_status`, `supply_status`, `balance_label`) dùng để lọc Vendor có nguy cơ.
- Mọi kết quả chỉ mang tính hỗ trợ quyết định: không tự sửa giá, tồn kho, kế hoạch hay tạo cam kết.

## 4. Vận hành

1. Job hằng tuần (sáng thứ Hai): export read-only → adapter → `run_pipeline.py` với cấu hình "production"
   (bỏ bước mô phỏng, `future_origin` = tuần hiện tại) → ghi kết quả + `run_metadata.json` vào bảng `forecast_runs`.
2. NestJS module `forecasting` (read-only): `GET /vendor/forecasts?weeks=4`, `GET /admin/forecasts/marketplace`.
3. FE: thay mock `HarvestPlan` bằng API kế hoạch thật; trang `vendor/supply-plan` hiển thị dự báo nguồn cung và
   cân đối; `admin/reports` thêm tab dự báo cung cầu theo nhóm hàng/khu vực.
4. Khi có dữ liệu thật: huấn luyện lại, đánh giá lại bằng đúng quy trình rolling-origin; không dùng tham số rút ra từ dữ liệu mô phỏng.
