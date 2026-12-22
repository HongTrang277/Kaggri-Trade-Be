"""Tổng hợp dự báo toàn sàn (phục vụ Admin) từ kết quả chi tiết của Vendor.

- Nguồn cung: kịch bản Monte Carlo của các Vendor được sinh CHUNG (cùng chỉ số kịch bản, cú sốc chung theo
  nhóm hàng) -> cộng kịch bản rồi tính lại P10/P50/P90 -> là phân vị hợp lệ của tổng.
- Nhu cầu: LightGBM Quantile chỉ cho phân vị biên của từng chuỗi, không có phân phối đồng thời -> KHÔNG coi tổng
  phân vị là phân vị toàn sàn. Chỉ công bố: tổng đã cam kết, tổng P50 (chỉ số tổng hợp xấp xỉ) và cận đồng biến
  (tổng P10, tổng P90 = khoảng rộng nhất có thể nếu mọi chuỗi biến động cùng chiều).
- Cân đối toàn sàn chỉ theo TỪNG nhóm nông sản; tổng kg của mọi nhóm chỉ là thống kê quản trị.
- Cột ``publishable_to_vendors``: chỉ công bố cho Vendor khi số Vendor đóng góp >= ngưỡng (tránh lộ số liệu
  của một Vendor cụ thể).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .domain import CATEGORY_NAMES, CATEGORY_PROFILES, REGION_NAMES


def demand_aggregates(dem: pd.DataFrame, cfg: dict) -> pd.DataFrame:
    k = cfg["balance"]["min_vendors_for_public_aggregate"]
    d = dem.copy()
    d["p50_or_committed"] = d.p50.fillna(d.committed)
    rows = []
    for level, keys in (("CATEGORY", ["category_slug"]), ("CATEGORY_REGION", ["category_slug", "delivery_region"]),
                        ("REGION_ALL_CATEGORIES", ["delivery_region"]), ("ALL", [])):
        g = d.groupby(keys + ["h", "target_week"]) if keys else d.groupby(["h", "target_week"])
        a = g.agg(committed_kg=("committed", "sum"), sum_p50_kg=("p50_or_committed", "sum"),
                  comonotonic_lower_kg=("p10", "sum"), comonotonic_upper_kg=("p90", "sum"),
                  n_vendors=("vendor_id", "nunique"), n_series=("series_id", "size"),
                  n_series_insufficient=("history_status", lambda s: int((s == "INSUFFICIENT_HISTORY").sum())))
        a = a.reset_index()
        a.insert(0, "aggregation_level", level)
        rows.append(a)
    out = pd.concat(rows, ignore_index=True)
    out["publishable_to_vendors"] = out.n_vendors >= k
    out["use_for_balance"] = out.aggregation_level.isin(["CATEGORY", "CATEGORY_REGION"])
    out["note"] = "Tổng P50 là chỉ số tổng hợp, không phải trung vị toàn sàn; cận đồng biến không phải khoảng 80%"
    return out


def supply_aggregates(sup: pd.DataFrame, sims: np.ndarray, vc: pd.DataFrame, origin: int, cfg: dict) -> pd.DataFrame:
    k = cfg["balance"]["min_vendors_for_public_aggregate"]
    rows = []
    groups = [("CATEGORY", ["category_slug"]), ("CATEGORY_WAREHOUSE", ["category_slug", "warehouse_province"]),
              ("WAREHOUSE_ALL_CATEGORIES", ["warehouse_province"]), ("ALL", [])]
    active = sup.groupby("vc_id").hist_weeks.first().reindex(vc.vc_id).fillna(0).to_numpy() > 0
    for level, keys in groups:
        parts = vc[active].groupby(keys) if keys else [((), vc[active])]
        for key, g in parts:
            key = key if isinstance(key, tuple) else (key,)
            idx = g.vc_id.to_numpy()
            tot = sims[idx].sum(axis=0)  # [4, n_sims]
            q = np.quantile(tot, [0.1, 0.5, 0.9], axis=1)
            for h in range(4):
                rows.append({"aggregation_level": level, **dict(zip(keys, key)), "origin": origin, "h": h + 1,
                             "target_week": origin + h, "p10_kg": q[0, h], "p50_kg": q[1, h], "p90_kg": q[2, h],
                             "mean_kg": tot[h].mean(), "n_vendors": int(g.vendor_id.nunique())})
    out = pd.DataFrame(rows)
    out["publishable_to_vendors"] = out.n_vendors >= k
    out["use_for_balance"] = out.aggregation_level.isin(["CATEGORY", "CATEGORY_WAREHOUSE"])
    out["method"] = "Cộng kịch bản Monte Carlo đồng thời rồi tính lại phân vị"
    return out


def marketplace_balance(dem_agg: pd.DataFrame, sup_agg: pd.DataFrame, inv0_by_cat: pd.Series, cfg: dict) -> pd.DataFrame:
    d = dem_agg[dem_agg.aggregation_level == "CATEGORY"][["category_slug", "h", "target_week", "committed_kg",
                                                          "sum_p50_kg", "comonotonic_lower_kg", "comonotonic_upper_kg"]]
    s = sup_agg[sup_agg.aggregation_level == "CATEGORY"][["category_slug", "h", "p10_kg", "p50_kg", "p90_kg"]]
    b = d.merge(s, on=["category_slug", "h"]).sort_values(["category_slug", "h"])
    out = []
    for c, g in b.groupby("category_slug"):
        carry = CATEGORY_PROFILES[c]["carry_rate"]
        cur = float(inv0_by_cat.get(c, 0.0))
        g = g.copy()
        g.insert(1, "category_name", CATEGORY_NAMES[c])
        g["inventory_start_kg"] = cur
        inv, unmet = [], []
        for sp, dp in zip(g.p50_kg, g.sum_p50_kg):
            left = cur + sp - dp
            unmet.append(max(0.0, -left))
            cur = max(0.0, left) * carry
            inv.append(cur)
        g["base_end_inventory_kg"] = inv
        g["base_unmet_kg"] = unmet
        g["net_new_supply_minus_demand_kg"] = g.p50_kg - g.sum_p50_kg
        thr = cfg["balance"]["perishable_cover_weeks"] if CATEGORY_PROFILES[c]["perishable"] else cfg["balance"]["storable_cover_weeks"]
        cover = np.array(inv) / max(g.sum_p50_kg.mean(), 1e-9)
        g["base_cover_weeks"] = cover
        g["indicative_label"] = np.select([np.array(unmet) > 0, cover > thr], ["THIEU_HUT", "DU_THUA"], "CAN_DOI")
        out.append(g)
    res = pd.concat(out, ignore_index=True)
    res["note"] = ("Chỉ dấu tổng hợp theo nhóm hàng (không phải xác suất); thiếu hụt cục bộ của từng Vendor "
                   "có thể bị che bởi dư thừa của Vendor khác - xem cân đối cấp Vendor")
    return res


def region_label(r):
    return REGION_NAMES.get(r, r)
