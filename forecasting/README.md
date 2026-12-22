# Phân hệ dự báo nhu cầu và nguồn cung nông sản – Kaggri (thực nghiệm)

Dự báo 1–4 tuần, độ phân giải tuần, cho từng Vendor:

- **Nhu cầu thu mua**: `Vendor × nhóm nông sản × khu vực giao × tuần` – LightGBM Quantile toàn cục (P10/P50/P90).
- **Nguồn cung mới**: `Vendor × nhóm nông sản × kho (tỉnh) × tuần` – kế hoạch cung ứng + Empirical Bayes + Monte Carlo.
- **Cân đối cung cầu** cấp Vendor và **tổng hợp toàn sàn** cho Admin.

> Dữ liệu thực nghiệm là **mô phỏng** theo cấu trúc Kaggri (Kaggri chưa có lịch sử giao dịch). Xem `docs/DATASET.md`.

## Cài đặt

Python ≥ 3.11 (đã chạy với 3.12.10, CPU, không cần GPU).

```powershell
cd kaggri-Trade-Be\forecasting
pip install -r requirements.txt
```

## Chạy lại toàn bộ pipeline

```powershell
python run_pipeline.py --config configs/quick.toml          # ~20 giây: sinh dữ liệu + huấn luyện + đánh giá + dự báo + biểu đồ
python run_pipeline.py --config configs/full.toml --reuse-data   # đánh giá rolling-origin hằng tuần, 1.000 lượt Monte Carlo
python -m unittest discover -s tests -v                       # 11 kiểm thử
```

Pipeline dừng với lỗi nếu bất kỳ kiểm tra hợp lệ nào thất bại (`outputs/<mode>/validation_report.json`).
Seed cố định (`20261128`) → sinh lại cho cùng dataset (hash trong `data/simulated/manifest.json`).

## Cấu trúc

```
forecasting/
  run_pipeline.py               lệnh chạy duy nhất
  configs/quick.toml, full.toml cấu hình thực nghiệm (split, siêu tham số, số lượt MC)
  kaggri_forecast/
    catalog.py                  đọc seed Kaggri (chỉ đọc) -> Vendor/sản phẩm/danh mục, quy đổi kg
    kaggri_adapter.py           chuyển bảng Prisma (orders, revisions, inventories) -> định dạng huấn luyện
    simulate.py                 bộ sinh dữ liệu mô phỏng
    panel.py                    tổng hợp chuỗi, tái tạo nhu cầu đã cam kết tại từng mốc
    demand_features.py          đặc trưng tại mốc T (chỉ dữ liệu <= T-1)
    demand_model.py             LightGBM Quantile, conformal calibration, baseline MA(4)/Seasonal Naive
    supply_model.py             Empirical Bayes + Monte Carlo, baseline PLAN / PLAN x RATIO
    balance.py, aggregate.py    cân đối Vendor, tổng hợp toàn sàn
    metrics.py, validation.py   chỉ số đánh giá, kiểm tra hợp lệ / rò rỉ
    plots.py, pipeline.py       biểu đồ, điều phối
  tests/                        unittest
  data/simulated/               dataset sinh ra (tách biệt dữ liệu vận hành)
  outputs/quick|full/
    forecasts/                  dự báo 4 tuần tới (Vendor, cân đối, toàn sàn) – CSV
    evaluation/                 bảng chỉ số (CSV) + dự báo trên tập kiểm thử (Parquet)
    models/                     mô hình LightGBM (.txt), tham số EB, hiệu chỉnh, mức quan trọng đặc trưng
    figures/                    bieu_do_1_du_bao_nhu_cau.png, bieu_do_2_du_bao_nguon_cung.png (300 DPI)
    report_tables.md            toàn bộ bảng kết quả (tự sinh)
    run_metadata.json           cấu hình, seed, phiên bản thư viện, commit BE/FE, thời gian từng công đoạn
  docs/DATASET.md               nguồn gốc, cơ chế sinh, giả định, hạn chế của dataset
  docs/INTEGRATION.md           phương án tích hợp BE/FE và phân quyền
  EXPERIMENT_REPORT.md          báo cáo thực nghiệm (phục vụ mục 3.5.7)
```

## Thiết kế thời gian

Tuần 0 = 04/12/2023; lịch sử tuần 0–155. Giai đoạn 1: huấn luyện nhãn < tuần 128, validation mốc 128–140
(early stopping, hiệu chỉnh khoảng). Giai đoạn 2: huấn luyện nhãn < 144, kiểm thử mốc 144/148/152 (quick) hoặc
144–152 (full). Mô hình cuối: nhãn ≤ 155, dự báo từ mốc 156 (tuần 30/11/2026) cho 4 tuần.
