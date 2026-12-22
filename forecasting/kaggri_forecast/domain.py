"""Định nghĩa nghiệp vụ dùng chung: lịch tuần, khu vực, đặc điểm nhóm nông sản.

Lưu ý: tham số trong CATEGORY_PROFILES là GIẢ ĐỊNH MÔ PHỎNG (được tài liệu hóa trong
docs/DATASET.md). Mô hình dự báo KHÔNG đọc các tham số sinh dữ liệu này, trừ
``perishable`` và ``carry_rate`` - là thuộc tính nghiệp vụ suy ra từ hạn sử dụng
(attributes.shelfLifeDescription trong seed) và chỉ dùng ở bước cân đối tồn kho.
"""
from __future__ import annotations

from datetime import date, timedelta

import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------- lịch

WEEK0 = date(2023, 12, 4)  # thứ Hai


def week_start(idx: int | np.ndarray) -> pd.DatetimeIndex | date:
    if np.isscalar(idx):
        return WEEK0 + timedelta(weeks=int(idx))
    return pd.to_datetime(WEEK0) + pd.to_timedelta(np.asarray(idx) * 7, unit="D")


def week_index(d: date | pd.Timestamp) -> int:
    d = pd.Timestamp(d).date()
    return (d - WEEK0).days // 7


# Mùng 1 Tết Nguyên đán (âm lịch)
TET_DATES = [date(2023, 1, 22), date(2024, 2, 10), date(2025, 1, 29), date(2026, 2, 17), date(2027, 2, 6)]
# Ngày nghỉ lễ dương lịch có ảnh hưởng vận chuyển
HOLIDAYS = [(4, 30), (5, 1), (9, 2), (1, 1)]


def calendar_frame(n_weeks: int) -> pd.DataFrame:
    """Đặc trưng lịch cho từng tuần (chỉ phụ thuộc ngày tháng, biết trước)."""
    idx = np.arange(n_weeks)
    starts = week_start(idx)
    tet_weeks = np.array([week_index(d) for d in TET_DATES])
    rows = []
    for i, s in zip(idx, starts):
        diffs = tet_weeks - i  # >0: Tết còn bao nhiêu tuần nữa
        j = np.argmin(np.abs(diffs))
        wtt = int(diffs[j])
        days = [s + pd.Timedelta(days=k) for k in range(7)]
        hol = any((d.month, d.day) in HOLIDAYS for d in days)
        mid = s + pd.Timedelta(days=3)
        rows.append(
            dict(
                week_index=i,
                week_start=s.date(),
                week_of_year=int(mid.isocalendar().week),
                month=int(mid.month),
                weeks_to_tet=int(np.clip(wtt, -10, 10)),
                is_tet_week=int(wtt == 0),
                is_pre_tet=int(1 <= wtt <= 4),
                is_holiday_week=int(hol),
            )
        )
    return pd.DataFrame(rows)


# ----------------------------------------------------------------------------- khu vực
# Khu vực giao hàng suy ra từ ParentOrder.deliveryAddressSnapshot.province.
DELIVERY_REGIONS = {
    "MIEN_BAC": "Miền Bắc",
    "MIEN_TRUNG": "Miền Trung - Tây Nguyên",
    "MIEN_NAM": "Miền Nam",
}
REGION_ADJACENT = {
    "MIEN_BAC": ["MIEN_TRUNG"],
    "MIEN_TRUNG": ["MIEN_BAC", "MIEN_NAM"],
    "MIEN_NAM": ["MIEN_TRUNG"],
}
# Bảng ánh xạ tỉnh -> khu vực (rút gọn, đủ cho các tỉnh trong seed và các tỉnh lớn).
PROVINCE_TO_REGION = {
    **{p: "MIEN_BAC" for p in [
        "Hà Nội", "Hải Phòng", "Quảng Ninh", "Bắc Ninh", "Hưng Yên", "Hải Dương", "Thái Nguyên",
        "Lào Cai", "Sơn La", "Hòa Bình", "Phú Thọ", "Vĩnh Phúc", "Nam Định", "Ninh Bình", "Thái Bình",
        "Bắc Giang", "Lạng Sơn", "Hà Giang", "Cao Bằng", "Điện Biên", "Lai Châu", "Yên Bái", "Tuyên Quang",
        "Bắc Kạn", "Hà Nam"]},
    **{p: "MIEN_TRUNG" for p in [
        "Đà Nẵng", "Huế", "Thừa Thiên Huế", "Quảng Nam", "Quảng Ngãi", "Bình Định", "Phú Yên",
        "Khánh Hòa", "Ninh Thuận", "Bình Thuận", "Nghệ An", "Hà Tĩnh", "Thanh Hóa", "Quảng Bình",
        "Quảng Trị", "Lâm Đồng", "Đắk Lắk", "Đắk Nông", "Gia Lai", "Kon Tum"]},
    **{p: "MIEN_NAM" for p in [
        "Hồ Chí Minh", "TP. Hồ Chí Minh", "Thành phố Hồ Chí Minh", "Cần Thơ", "Bình Dương", "Đồng Nai",
        "Bà Rịa - Vũng Tàu", "Long An", "Tiền Giang", "Bến Tre", "Vĩnh Long", "Trà Vinh", "Đồng Tháp",
        "An Giang", "Kiên Giang", "Hậu Giang", "Sóc Trăng", "Bạc Liêu", "Cà Mau", "Tây Ninh", "Bình Phước"]},
}


def province_to_region(province: str | None) -> str | None:
    if not province:
        return None
    return PROVINCE_TO_REGION.get(province.strip())


# ----------------------------------------------------------------------------- nhóm nông sản
# demand_*: mùa vụ nhu cầu; supply_*: mùa vụ nguồn cung; cadence: chu kỳ khai báo kế hoạch (tuần).
# advance_share: tỷ trọng đơn đặt trước/định kỳ; tet_uplift: tăng nhu cầu trước Tết.
# p_fail: xác suất kế hoạch thất bại; ratio_mult: hệ số thực hiện sản lượng theo nhóm.
CATEGORY_PROFILES: dict[str, dict] = {
    "vegetables": dict(name="Rau củ", perishable=True, carry_rate=0.6, demand_amp=0.15, demand_peak=50,
                       supply_amp=0.0, supply_peak=50, cadence=1, advance_share=0.25, tet_uplift=0.35,
                       elasticity=-0.9, p_fail=0.03, ratio_mult=0.97, price_amp=0.12),
    "fruits": dict(name="Trái cây", perishable=True, carry_rate=0.7, demand_amp=0.45, demand_peak=26,
                   supply_amp=0.9, supply_peak=26, cadence=2, advance_share=0.30, tet_uplift=0.6,
                   elasticity=-1.1, p_fail=0.07, ratio_mult=0.92, price_amp=0.2),
    "rice-grains": dict(name="Gạo và ngũ cốc", perishable=False, carry_rate=0.99, demand_amp=0.08, demand_peak=4,
                        supply_amp=0.7, supply_peak=16, cadence=4, advance_share=0.5, tet_uplift=0.3,
                        elasticity=-0.6, p_fail=0.02, ratio_mult=0.98, price_amp=0.08),
    "mushrooms": dict(name="Nấm", perishable=True, carry_rate=0.55, demand_amp=0.2, demand_peak=2,
                      supply_amp=0.15, supply_peak=2, cadence=1, advance_share=0.2, tet_uplift=0.45,
                      elasticity=-1.0, p_fail=0.04, ratio_mult=0.94, price_amp=0.1),
    "spices": dict(name="Gia vị", perishable=False, carry_rate=0.97, demand_amp=0.12, demand_peak=6,
                   supply_amp=0.4, supply_peak=40, cadence=3, advance_share=0.35, tet_uplift=0.5,
                   elasticity=-0.7, p_fail=0.03, ratio_mult=0.95, price_amp=0.15),
    "dried-agricultural-products": dict(name="Nông sản khô", perishable=False, carry_rate=0.99, demand_amp=0.15,
                                        demand_peak=8, supply_amp=0.3, supply_peak=36, cadence=4,
                                        advance_share=0.45, tet_uplift=1.0, elasticity=-0.8, p_fail=0.02,
                                        ratio_mult=0.97, price_amp=0.1),
    "tea-coffee": dict(name="Trà và cà phê", perishable=False, carry_rate=0.99, demand_amp=0.2, demand_peak=4,
                       supply_amp=0.6, supply_peak=48, cadence=3, advance_share=0.4, tet_uplift=0.8,
                       elasticity=-0.7, p_fail=0.04, ratio_mult=0.95, price_amp=0.12),
    "agricultural-byproducts": dict(name="Phụ phẩm nông nghiệp", perishable=False, carry_rate=0.995,
                                    demand_amp=0.25, demand_peak=40, supply_amp=0.7, supply_peak=18, cadence=4,
                                    advance_share=0.5, tet_uplift=0.0, elasticity=-0.5, p_fail=0.03,
                                    ratio_mult=0.96, price_amp=0.15),
    # Ngoài phạm vi dự báo kg (đơn vị BUNCH/PIECE không có hệ số quy đổi hợp lệ)
    "flowers-plants": dict(name="Hoa và cây trồng", perishable=True, carry_rate=0.6, demand_amp=0.3,
                           demand_peak=4, supply_amp=0.3, supply_peak=4, cadence=2, advance_share=0.3,
                           tet_uplift=1.2, elasticity=-0.9, p_fail=0.05, ratio_mult=0.93, price_amp=0.15),
}

CATEGORY_NAMES = {k: v["name"] for k, v in CATEGORY_PROFILES.items()}
REGION_NAMES = DELIVERY_REGIONS

PLAN_CONFIDENCE = ["high", "medium", "estimated"]  # khớp HarvestPlan.confidence phía Frontend
CONFIDENCE_LABELS = {"high": "Chắc chắn", "medium": "Trung bình", "estimated": "Ước tính"}
