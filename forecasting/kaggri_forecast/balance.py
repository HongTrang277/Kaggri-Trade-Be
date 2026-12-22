"""Cân đối cung cầu cấp Vendor x nhóm nông sản cho 4 tuần tới (kịch bản, không phải xác suất).

Quy tắc chống tính trùng:
- Nhu cầu tổng D đã bao gồm phần đã cam kết -> KHÔNG trừ thêm lượng cam kết/reservedQuantity khỏi nguồn cung.
  Tồn kho đầu kỳ dùng onHand (không phải onHand - reserved).
- Nguồn cung của Vendor (một kho) được cân đối với TỔNG nhu cầu mọi khu vực của Vendor; không cấp toàn bộ
  hàng khả dụng cho từng khu vực một cách độc lập.
- Tổng nhu cầu nhiều khu vực: cộng P50 (xấp xỉ) và cộng P10/P90 (cận dưới/trên dưới giả định đồng biến);
  vì vậy các kịch bản chỉ là kịch bản ứng suất, KHÔNG phải phân vị của chênh lệch cung - cầu.
Tồn kho chuyển kỳ: I_h = max(0, I_{h-1} + S_h - D_h) * carry_rate (hệ số còn lại sau hư hao theo nhóm hàng).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .domain import CATEGORY_PROFILES

SCENARIOS = {"base": ("s_p50", "d_p50"), "shortage_stress": ("s_p10", "d_p90"), "surplus_stress": ("s_p90", "d_p10")}


def _project(I0, S, D, carry):
    inv, unmet = [], []
    cur = I0
    for s, d in zip(S, D):
        left = cur + s - d
        unmet.append(max(0.0, -left))
        cur = max(0.0, left) * carry
        inv.append(cur)
    return np.array(inv), np.array(unmet)


def vendor_balance(dem: pd.DataFrame, sup: pd.DataFrame, vc: pd.DataFrame, inv0: np.ndarray, cfg: dict) -> pd.DataFrame:
    d = (dem.groupby(["vc_id", "h", "target_week"])
            .agg(d_committed=("committed", "sum"), d_p10=("p10", "sum"), d_p50=("p50", "sum"), d_p90=("p90", "sum"),
                 n_regions=("series_id", "size"),
                 n_insufficient=("history_status", lambda s: int((s == "INSUFFICIENT_HISTORY").sum())))
            .reset_index())
    s = sup.rename(columns={"p10": "s_p10", "p50": "s_p50", "p90": "s_p90"})[
        ["vc_id", "h", "s_p10", "s_p50", "s_p90", "supply_status", "history_status"]].rename(
        columns={"history_status": "supply_history_status"})
    b = d.merge(s, on=["vc_id", "h"], how="outer").merge(
        vc[["vc_id", "vendor_id", "source_vendor_id", "display_name", "category_slug", "warehouse_province"]], on="vc_id")
    b = b.sort_values(["vc_id", "h"]).reset_index(drop=True)
    pc, sc = cfg["balance"]["perishable_cover_weeks"], cfg["balance"]["storable_cover_weeks"]
    out = []
    for k, g in b.groupby("vc_id"):
        g = g.sort_values("h").copy()
        c = g.category_slug.iloc[0]
        carry = CATEGORY_PROFILES[c]["carry_rate"]
        thr = pc if CATEGORY_PROFILES[c]["perishable"] else sc
        g["inventory_start_kg"] = inv0[k]
        dmean = max(g.d_p50.fillna(0).mean(), 1e-9)
        for name, (sc_col, dc_col) in SCENARIOS.items():
            inv, unmet = _project(inv0[k], g[sc_col].fillna(0).to_numpy(), g[dc_col].fillna(0).to_numpy(), carry)
            g[f"{name}_end_inventory_kg"] = inv
            g[f"{name}_unmet_kg"] = unmet
            g[f"{name}_cover_weeks"] = inv / dmean
        g["shortage_risk"] = np.select([g.base_unmet_kg > 0, g.shortage_stress_unmet_kg > 0], ["HIGH", "POSSIBLE"], "LOW")
        g["surplus_risk"] = np.select([g.base_cover_weeks > thr, g.surplus_stress_cover_weeks > thr],
                                      ["HIGH", "POSSIBLE"], "LOW")
        g["cover_threshold_weeks"] = thr
        insufficient = (g.n_insufficient.fillna(0) > 0) | (g.supply_history_status == "NOT_ACTIVE")
        g["balance_label"] = np.select(
            [insufficient & (g.n_insufficient == g.n_regions), g.shortage_risk == "HIGH", g.surplus_risk == "HIGH",
             g.shortage_risk == "POSSIBLE", g.surplus_risk == "POSSIBLE"],
            ["CHUA_DU_DU_LIEU", "NGUY_CO_THIEU_HANG", "NGUY_CO_TON_DONG", "CO_THE_THIEU_HANG", "CO_THE_TON_DONG"],
            "CAN_DOI")
        g["data_note"] = np.where(insufficient, "Một phần nhu cầu thuộc chuỗi chưa đủ lịch sử: chỉ tính phần đã cam kết", "")
        g["uncertainty_ratio"] = ((g.d_p90 - g.d_p10).fillna(0) + (g.s_p90 - g.s_p10).fillna(0)) / (
            g.d_p50.fillna(0) + g.s_p50.fillna(0)).replace(0, np.nan)
        out.append(g)
    return pd.concat(out, ignore_index=True)
