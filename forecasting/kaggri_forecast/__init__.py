"""Phân hệ dự báo nhu cầu và nguồn cung nông sản Kaggri (thực nghiệm, Python).

Các thành phần:
- catalog / kaggri_adapter: đọc dữ liệu Kaggri (seed hoặc bảng DB) và chuyển sang định dạng chuẩn.
- simulate: sinh dữ liệu chuỗi thời gian mô phỏng tương thích nghiệp vụ Kaggri.
- panel / demand_features: tổng hợp chuỗi, tái tạo trạng thái tại mốc dự báo, tạo đặc trưng.
- demand_model: LightGBM Quantile (P10/P50/P90) toàn cục + baseline.
- supply_model: Empirical Bayes + Monte Carlo trên kế hoạch cung ứng + baseline.
- balance / aggregate: cân đối cung cầu Vendor và tổng hợp toàn sàn.
- metrics / evaluation / plots / validation: đánh giá, biểu đồ, kiểm tra hợp lệ.
"""

__version__ = "0.1.0"
MODEL_VERSION = "kaggri-forecast-0.1.0"
