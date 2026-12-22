"""AI-01 Demand Forecasting Pipeline (chế độ demand_v2 trên Data V2.1).

Hỗ trợ hai phạm vi độc lập:
- VENDOR: vendor_id x catalog_item_code x region_code (NORTH/CENTRAL/SOUTH + ALL tổng hợp trực tiếp)
- MARKET: catalog_item_code x region_code (+ ALL, COMMODITY, CATEGORY, PLATFORM tổng hợp trực tiếp)

Quy tắc khoa học & chống rò rỉ nghiêm ngặt:
1. Tái tạo cam kết C[k, T, h-1] cho MỌI mốc T từ fact_transactions_v21.parquet (created_week < T, target_week == T+h-1,
   chưa hủy trước T), đối chiếu chính xác với 4 mốc sẵn có (144, 148, 152, 156).
2. Mọi đặc trưng, thang đo s_T, trạng thái lịch sử, độ phủ 13 tuần (riêng DEMO vs ALL) và giá đều tính lại tại từng mốc T
   chỉ từ dữ liệu <= T-1. KHÔNG dùng độ phủ cuối kỳ hay tồn kho mốc 156 cho quá khứ.
3. Học phần dư chuẩn hóa (D - C)/s với 3 mô hình LightGBM Quantile (0.1 / 0.5 / 0.9) + hiệu chỉnh CQR trên validation;
   so sánh cùng tập mẫu với MA4 và Seasonal Naive 52 tuần (hiệu chỉnh khoảng trên validation); chọn phương pháp theo
   (scope, level, h) bằng validation trước khi chạy test cuốn chiếu 9 mốc (144..152).
4. Tổng hợp quan sát trước rồi ước lượng phân vị trực tiếp cho cấp ALL / COMMODITY / CATEGORY / PLATFORM;
   KHÔNG cộng P10/P50/P90 từ các chuỗi con.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import warnings
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np
import pandas as pd

from .metrics import score_frame

QS = (0.1, 0.5, 0.9)
HORIZONS = (1, 2, 3, 4)
REGIONS = ("NORTH", "CENTRAL", "SOUTH")

CAT_FEATURES_V2 = [
    "scope",
    "level",
    "vendor_id",
    "catalog_item_code",
    "commodity_code",
    "category_slug",
    "region_code",
]
NUM_FEATURES_V2 = [
    "h",
    "lag1",
    "lag2",
    "lag3",
    "lag4",
    "rm4",
    "rm8",
    "rm13",
    "rm26",
    "rstd8",
    "zero13",
    "trend4_13",
    "ly_t",
    "ly_mean3",
    "ly_season",
    "committed_n",
    "committed_share_ly",
    "unbooked_median13",
    "unbooked_mean4",
    "recent_demo_share4",
    "recent_demo_share13",
    "price_rel26",
    "price_chg4",
    "stockout4",
    "unmet_share4",
    "active_vendors_13w_all",
    "week_of_year",
    "month",
    "weeks_to_tet",
    "is_tet_week",
    "is_pre_tet",
    "is_holiday_week",
    "log_scale",
    "hist_weeks",
]
FEATURES_V2 = NUM_FEATURES_V2 + CAT_FEATURES_V2


@dataclass
class DemandV2Panel:
    series: pd.DataFrame          # metadata per series_id
    Y: np.ndarray                 # [n_series, H] observed valid ordered_qty_kg (NaN before series active)
    Y_demo: np.ndarray            # [n_series, H] strictly DEMO_TRANSACTION ordered_qty_kg
    Y_sim: np.ndarray             # [n_series, H] strictly SIMULATED ordered_qty_kg
    UNMET: np.ndarray             # [n_series, H] unmet_qty_kg
    STOCKOUT: np.ndarray          # [n_series, H] stockout flag (bool)
    C: np.ndarray                 # [n_series, H+1, 4] total commitments at T for h=1..4
    C_demo: np.ndarray            # [n_series, H+1, 4] DEMO_TRANSACTION commitments
    C_sim: np.ndarray             # [n_series, H+1, 4] SIMULATED commitments
    PRICE: np.ndarray             # [n_series, H] known price <= week w
    VENDORS_13W_DEMO: np.ndarray  # [n_series, H+1] distinct demo vendors with active orders in [T-13, T-1]
    VENDORS_13W_ALL: np.ndarray   # [n_series, H+1] distinct all vendors with active orders in [T-13, T-1]
    H: int
    week0: date
    origin_t: int
    calendar: pd.DataFrame
    meta: dict[str, Any]


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _win(A: np.ndarray, lo: int, hi: int, fn) -> np.ndarray:
    lo = max(lo, 0)
    if hi <= lo:
        return np.full(A.shape[0], np.nan)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=RuntimeWarning)
        return fn(A[:, lo:hi], axis=1)


def _col(A: np.ndarray, j: int) -> np.ndarray:
    if 0 <= j < A.shape[1]:
        return A[:, j]
    return np.full(A.shape[0], np.nan)


def build_demand_v2_panel(data_dir: Path) -> DemandV2Panel:
    """Nạp Data V2.1 và dựng ma trận hai phạm vi (VENDOR & MARKET) cùng cam kết cho mọi mốc T ∈ [0..H]."""
    manifest = json.loads((data_dir / "manifest_v21.json").read_text(encoding="utf-8"))
    H = int(manifest["nHistoryWeeks"])
    origin_t = int(manifest["originWeekIndex"])
    week0 = date.fromisoformat(manifest["historyWeek0"])

    dim_items = pd.read_csv(data_dir / "dim_items_61.csv")
    dim_products = pd.read_csv(data_dir / "dim_products_v21.csv")
    dim_vendors = pd.read_csv(data_dir / "dim_vendors_v21.csv")
    cal = pd.read_csv(data_dir / "dim_calendar_v21.csv").set_index("week_index")
    tx = pd.read_parquet(data_dir / "fact_transactions_v21.parquet")
    wv = pd.read_parquet(data_dir / "fact_weekly_vendor_v21.parquet")
    wm = pd.read_parquet(data_dir / "fact_weekly_market_v21.parquet")
    inv_snap = pd.read_csv(data_dir / "fact_inventory_snapshot_t_v21.csv")

    kg_items = dim_items[dim_items["forecast_eligible"].astype(bool)].copy()
    item_meta = kg_items.set_index("catalog_item_code").to_dict(orient="index")
    vendor_name_map = dict(zip(dim_vendors["vendor_id"], dim_vendors["display_name"]))

    # Map active SKUs & MOQ per (vendor_id, catalog_item_code)
    pub_kg = dim_products[
        (dim_products["is_public"].astype(bool))
        & (dim_products["sale_unit"] == "KG")
        & (dim_products["catalog_item_code"].isin(item_meta.keys()))
    ].copy()
    vi_sku_map = (
        pub_kg.groupby(["vendor_id", "catalog_item_code"])
        .agg(
            sku_list=("sku", lambda s: "|".join(sorted(s.unique()))),
            product_ids=("product_id", lambda s: "|".join(sorted(s.unique()))),
            moq_min=("moq", "min"),
        )
        .to_dict(orient="index")
    )
    item_moq_map = pub_kg.groupby("catalog_item_code")["moq"].min().to_dict()

    # Determine start_week per (vendor_id, catalog_item_code, region_code) from activity_state != NOT_YET_OPEN
    active_wv = wv[wv["activity_state"] != "NOT_YET_OPEN"]
    v_start_map = active_wv.groupby(["vendor_id", "catalog_item_code", "region_code"])["week_index"].min().to_dict()

    # Build series catalog
    series_rows: list[dict[str, Any]] = []

    # 1) VENDOR / ITEM / REGION (513 active combos)
    v_combos = (
        wv[["vendor_id", "catalog_item_code", "region_code", "is_active_listing_combo"]]
        .drop_duplicates()
        .sort_values(["vendor_id", "catalog_item_code", "region_code"])
    )
    for r in v_combos.itertuples(index=False):
        im = item_meta[r.catalog_item_code]
        sk = vi_sku_map.get((r.vendor_id, r.catalog_item_code), {})
        sw = int(v_start_map.get((r.vendor_id, r.catalog_item_code, r.region_code), H))
        series_rows.append(
            dict(
                scope="VENDOR",
                level="ITEM",
                vendor_id=r.vendor_id,
                vendor_name=vendor_name_map.get(r.vendor_id, ""),
                series_code=r.catalog_item_code,
                series_name=im["product_name"],
                catalog_item_code=r.catalog_item_code,
                commodity_code=im["commodity_code"],
                category_slug=im["category_slug"],
                region_code=r.region_code,
                start_week=sw,
                moq_kg=float(sk.get("moq_min", item_moq_map.get(r.catalog_item_code, 10.0))),
                sku_list=sk.get("sku_list", ""),
                product_ids=sk.get("product_ids", ""),
                is_active_listing=bool(r.is_active_listing_combo),
            )
        )

    # 2) VENDOR / ITEM / ALL (171 vendor-item combos, direct aggregation across all regions)
    v_items = v_combos[["vendor_id", "catalog_item_code", "is_active_listing_combo"]].drop_duplicates().sort_values(
        ["vendor_id", "catalog_item_code"]
    )
    for r in v_items.itertuples(index=False):
        im = item_meta[r.catalog_item_code]
        sk = vi_sku_map.get((r.vendor_id, r.catalog_item_code), {})
        starts = [v_start_map.get((r.vendor_id, r.catalog_item_code, reg), H) for reg in REGIONS]
        series_rows.append(
            dict(
                scope="VENDOR",
                level="ITEM",
                vendor_id=r.vendor_id,
                vendor_name=vendor_name_map.get(r.vendor_id, ""),
                series_code=r.catalog_item_code,
                series_name=im["product_name"],
                catalog_item_code=r.catalog_item_code,
                commodity_code=im["commodity_code"],
                category_slug=im["category_slug"],
                region_code="ALL",
                start_week=int(min(starts)),
                moq_kg=float(sk.get("moq_min", item_moq_map.get(r.catalog_item_code, 10.0))),
                sku_list=sk.get("sku_list", ""),
                product_ids=sk.get("product_ids", ""),
                is_active_listing=bool(r.is_active_listing_combo),
            )
        )

    # 3) MARKET / ITEM / REGION (162) & ALL (54)
    for code in sorted(item_meta.keys()):
        im = item_meta[code]
        moq = float(item_moq_map.get(code, 10.0))
        for reg in (*REGIONS, "ALL"):
            series_rows.append(
                dict(
                    scope="MARKET",
                    level="ITEM",
                    vendor_id="MARKET_ALL",
                    vendor_name="Thị trường toàn sàn",
                    series_code=code,
                    series_name=im["product_name"],
                    catalog_item_code=code,
                    commodity_code=im["commodity_code"],
                    category_slug=im["category_slug"],
                    region_code=reg,
                    start_week=0,
                    moq_kg=moq,
                    sku_list="",
                    product_ids="",
                    is_active_listing=True,
                )
            )

    # 4) MARKET / COMMODITY / REGION + ALL
    cmd_meta = kg_items.groupby("commodity_code").first().to_dict(orient="index")
    for cmd_code in sorted(cmd_meta.keys()):
        cm = cmd_meta[cmd_code]
        for reg in (*REGIONS, "ALL"):
            series_rows.append(
                dict(
                    scope="MARKET",
                    level="COMMODITY",
                    vendor_id="MARKET_ALL",
                    vendor_name="Thị trường toàn sàn",
                    series_code=cmd_code,
                    series_name=cm["commodity_name"],
                    catalog_item_code="__AGG_COMMODITY__",
                    commodity_code=cmd_code,
                    category_slug=cm["category_slug"],
                    region_code=reg,
                    start_week=0,
                    moq_kg=10.0,
                    sku_list="",
                    product_ids="",
                    is_active_listing=True,
                )
            )

    # 5) MARKET / CATEGORY / REGION + ALL
    for cat_slug in sorted(kg_items["category_slug"].unique()):
        for reg in (*REGIONS, "ALL"):
            series_rows.append(
                dict(
                    scope="MARKET",
                    level="CATEGORY",
                    vendor_id="MARKET_ALL",
                    vendor_name="Thị trường toàn sàn",
                    series_code=cat_slug,
                    series_name=cat_slug,
                    catalog_item_code="__AGG_CATEGORY__",
                    commodity_code="__AGG_CATEGORY__",
                    category_slug=cat_slug,
                    region_code=reg,
                    start_week=0,
                    moq_kg=10.0,
                    sku_list="",
                    product_ids="",
                    is_active_listing=True,
                )
            )

    # 6) MARKET / PLATFORM / ALL (1 series)
    series_rows.append(
        dict(
            scope="MARKET",
            level="PLATFORM",
            vendor_id="MARKET_ALL",
            vendor_name="Thị trường toàn sàn",
            series_code="PLATFORM_ALL",
            series_name="Toàn sàn Kaggri Trade",
            catalog_item_code="__AGG_PLATFORM__",
            commodity_code="__AGG_PLATFORM__",
            category_slug="__AGG_PLATFORM__",
            region_code="ALL",
            start_week=0,
            moq_kg=10.0,
            sku_list="",
            product_ids="",
            is_active_listing=True,
        )
    )

    series = pd.DataFrame(series_rows)
    series["series_id"] = np.arange(len(series))
    n = len(series)

    # Lookup indices for vectorized accumulation from tx
    sid_v_reg = {
        (r.vendor_id, r.series_code, r.region_code): r.series_id
        for r in series[(series["scope"] == "VENDOR") & (series["region_code"] != "ALL")].itertuples(index=False)
    }
    sid_v_all = {
        (r.vendor_id, r.series_code): r.series_id
        for r in series[(series["scope"] == "VENDOR") & (series["region_code"] == "ALL")].itertuples(index=False)
    }
    sid_m_item = {
        (r.series_code, r.region_code): r.series_id
        for r in series[(series["scope"] == "MARKET") & (series["level"] == "ITEM")].itertuples(index=False)
    }
    sid_m_cmd = {
        (r.series_code, r.region_code): r.series_id
        for r in series[(series["scope"] == "MARKET") & (series["level"] == "COMMODITY")].itertuples(index=False)
    }
    sid_m_cat = {
        (r.series_code, r.region_code): r.series_id
        for r in series[(series["scope"] == "MARKET") & (series["level"] == "CATEGORY")].itertuples(index=False)
    }
    sid_m_plat = int(series.loc[series["level"] == "PLATFORM", "series_id"].iloc[0])

    # Enrich tx with commodity_code & category_slug
    tx_e = tx.copy()
    tx_e["commodity_code"] = tx_e["catalog_item_code"].map(lambda c: item_meta[c]["commodity_code"])
    tx_e["category_slug"] = tx_e["catalog_item_code"].map(lambda c: item_meta[c]["category_slug"])

    Y = np.zeros((n, H), dtype=float)
    Y_demo = np.zeros((n, H), dtype=float)
    Y_sim = np.zeros((n, H), dtype=float)
    UNMET = np.zeros((n, H), dtype=float)
    C = np.zeros((n, H + 1, 4), dtype=float)
    C_demo = np.zeros((n, H + 1, 4), dtype=float)
    C_sim = np.zeros((n, H + 1, 4), dtype=float)

    # Pre-map each tx row to ALL 9 series_ids it contributes to (direct aggregation, zero double-count per scope!)
    k_v_reg = np.array([sid_v_reg.get((v, c, r), -1) for v, c, r in zip(tx_e["vendor_id"], tx_e["catalog_item_code"], tx_e["region_code"])])
    k_v_all = np.array([sid_v_all.get((v, c), -1) for v, c in zip(tx_e["vendor_id"], tx_e["catalog_item_code"])])
    k_mi_reg = np.array([sid_m_item[(c, r)] for c, r in zip(tx_e["catalog_item_code"], tx_e["region_code"])])
    k_mi_all = np.array([sid_m_item[(c, "ALL")] for c in tx_e["catalog_item_code"]])
    k_mc_reg = np.array([sid_m_cmd[(cm, r)] for cm, r in zip(tx_e["commodity_code"], tx_e["region_code"])])
    k_mc_all = np.array([sid_m_cmd[(cm, "ALL")] for cm in tx_e["commodity_code"]])
    k_mg_reg = np.array([sid_m_cat[(cg, r)] for cg, r in zip(tx_e["category_slug"], tx_e["region_code"])])
    k_mg_all = np.array([sid_m_cat[(cg, "ALL")] for cg in tx_e["category_slug"]])
    k_mp = np.full(len(tx_e), sid_m_plat, dtype=int)
    all_key_arrays = [k_v_reg, k_v_all, k_mi_reg, k_mi_all, k_mc_reg, k_mc_all, k_mg_reg, k_mg_all, k_mp]

    # Populate observed historical demand Y (status == ACTIVE, target_week < H)
    is_act = (tx_e["status"] == "ACTIVE").to_numpy()
    tw_arr = tx_e["target_week"].to_numpy(int)
    in_hist = tw_arr < H
    mask_obs = is_act & in_hist
    qty_arr = tx_e["qty_kg"].to_numpy(float)
    unmet_arr = tx_e["unmet_qty_kg"].to_numpy(float)
    is_demo = (tx_e["source_type"] == "DEMO_TRANSACTION").to_numpy()
    is_sim = (tx_e["source_type"] == "SIMULATED").to_numpy()

    for k_arr in all_key_arrays:
        valid = mask_obs & (k_arr >= 0)
        np.add.at(Y, (k_arr[valid], tw_arr[valid]), qty_arr[valid])
        np.add.at(UNMET, (k_arr[valid], tw_arr[valid]), unmet_arr[valid])
        vd = valid & is_demo
        np.add.at(Y_demo, (k_arr[vd], tw_arr[vd]), qty_arr[vd])
        vs = valid & is_sim
        np.add.at(Y_sim, (k_arr[vs], tw_arr[vs]), qty_arr[vs])

    # Mark NOT_YET_OPEN weeks as NaN on VENDOR series (never conflate with 0!)
    weeks = np.arange(H)
    not_open_mask = weeks[None, :] < series["start_week"].to_numpy()[:, None]
    Y[not_open_mask] = np.nan
    STOCKOUT = UNMET > 1e-6

    # Populate EXACT point-in-time commitments C[k, T, h-1] for ALL T ∈ [0..H] & h ∈ [1..4]
    cw_arr = tx_e["created_week"].to_numpy(int)
    canc_arr = pd.to_numeric(tx_e["cancelled_week"].astype("Float64"), errors="coerce").fillna(np.inf).to_numpy(float)
    for h in HORIZONS:
        T_arr = tw_arr - (h - 1)
        ok_base = (cw_arr < T_arr) & (canc_arr >= T_arr) & (T_arr >= 0) & (T_arr <= H)
        for k_arr in all_key_arrays:
            ok = ok_base & (k_arr >= 0)
            np.add.at(C, (k_arr[ok], T_arr[ok], h - 1), qty_arr[ok])
            okd = ok & is_demo
            np.add.at(C_demo, (k_arr[okd], T_arr[okd], h - 1), qty_arr[okd])
            oks = ok & is_sim
            np.add.at(C_sim, (k_arr[oks], T_arr[oks], h - 1), qty_arr[oks])

    # Populate PRICE[k, w] strictly from market price series known at week w (using wm.effective_price_vnd)
    PRICE = np.full((n, H), np.nan, dtype=float)
    item_reg_price = (
        wm.pivot(index=["catalog_item_code", "region_code"], columns="week_index", values="effective_price_vnd")
        .reindex(columns=range(H))
    )
    item_all_price = (
        wm.groupby(["catalog_item_code", "week_index"])["effective_price_vnd"]
        .mean()
        .unstack()
        .reindex(columns=range(H))
    )
    cmd_reg_price = (
        wm.groupby(["commodity_code", "region_code", "week_index"])["effective_price_vnd"]
        .mean()
        .unstack()
        .reindex(columns=range(H))
    )
    cmd_all_price = (
        wm.groupby(["commodity_code", "week_index"])["effective_price_vnd"]
        .mean()
        .unstack()
        .reindex(columns=range(H))
    )
    cat_reg_price = (
        wm.groupby(["category_slug", "region_code", "week_index"])["effective_price_vnd"]
        .mean()
        .unstack()
        .reindex(columns=range(H))
    )
    cat_all_price = (
        wm.groupby(["category_slug", "week_index"])["effective_price_vnd"]
        .mean()
        .unstack()
        .reindex(columns=range(H))
    )
    plat_price = wm.groupby("week_index")["effective_price_vnd"].mean().reindex(range(H)).to_numpy(float)

    for r in series.itertuples(index=False):
        sid = r.series_id
        if r.level == "ITEM":
            if r.region_code == "ALL":
                PRICE[sid] = item_all_price.loc[r.catalog_item_code].to_numpy(float)
            else:
                PRICE[sid] = item_reg_price.loc[(r.catalog_item_code, r.region_code)].to_numpy(float)
        elif r.level == "COMMODITY":
            if r.region_code == "ALL":
                PRICE[sid] = cmd_all_price.loc[r.commodity_code].to_numpy(float)
            else:
                PRICE[sid] = cmd_reg_price.loc[(r.commodity_code, r.region_code)].to_numpy(float)
        elif r.level == "CATEGORY":
            if r.region_code == "ALL":
                PRICE[sid] = cat_all_price.loc[r.category_slug].to_numpy(float)
            else:
                PRICE[sid] = cat_reg_price.loc[(r.category_slug, r.region_code)].to_numpy(float)
        else:
            PRICE[sid] = plat_price

    # Compute rolling 13-week distinct active contributing vendors BEFORE EACH T ∈ [0..H]
    # STRICTLY separate DEMO_TRANSACTION-only vs ALL!
    VENDORS_13W_DEMO = np.zeros((n, H + 1), dtype=int)
    VENDORS_13W_ALL = np.zeros((n, H + 1), dtype=int)

    # Active vendor x week indicator from tx_e (status == ACTIVE, target_week < H)
    act_tx = tx_e[mask_obs][["vendor_id", "catalog_item_code", "commodity_code", "category_slug", "region_code", "target_week", "source_type"]]

    # Helper to populate distinct vendor counts over rolling 13-week windows [T-13, T-1]
    def _fill_13w_vendor_counts(df_sub: pd.DataFrame, out_mat: np.ndarray) -> None:
        if df_sub.empty:
            return
        # VENDOR series always have 1 if that vendor had any order in [T-13, T-1], else 0
        for (v, c, r), g in df_sub.groupby(["vendor_id", "catalog_item_code", "region_code"]):
            sid = sid_v_reg.get((v, c, r))
            if sid is None:
                continue
            wks = np.unique(g["target_week"].to_numpy(int))
            presence = np.zeros(H, dtype=int)
            presence[wks] = 1
            csum = np.concatenate([[0], np.cumsum(presence)])
            for T in range(1, H + 1):
                out_mat[sid, T] = 1 if (csum[T] - csum[max(0, T - 13)]) > 0 else 0

        for (v, c), g in df_sub.groupby(["vendor_id", "catalog_item_code"]):
            sid = sid_v_all.get((v, c))
            if sid is None:
                continue
            wks = np.unique(g["target_week"].to_numpy(int))
            presence = np.zeros(H, dtype=int)
            presence[wks] = 1
            csum = np.concatenate([[0], np.cumsum(presence)])
            for T in range(1, H + 1):
                out_mat[sid, T] = 1 if (csum[T] - csum[max(0, T - 13)]) > 0 else 0

        # MARKET levels: sum distinct vendors active in [T-13, T-1]
        def _count_group(group_cols: list[str], sid_lookup: dict, fixed_region: str | None = None) -> None:
            for key, g in df_sub.groupby(group_cols):
                if fixed_region is None:
                    sid = sid_lookup.get(key)
                else:
                    k_val = key[0] if isinstance(key, tuple) else key
                    sid = sid_lookup.get((k_val, fixed_region))
                if sid is None:
                    continue
                # Vectorized per-vendor prefix sum
                v_weeks = g.groupby("vendor_id")["target_week"].unique()
                acc = np.zeros(H + 1, dtype=int)
                for wks in v_weeks:
                    pres = np.zeros(H, dtype=int)
                    pres[wks] = 1
                    csum = np.concatenate([[0], np.cumsum(pres)])
                    lo_idx = np.maximum(0, np.arange(H + 1) - 13)
                    acc += ((csum[np.arange(H + 1)] - csum[lo_idx]) > 0).astype(int)
                out_mat[sid] = acc

        _count_group(["catalog_item_code", "region_code"], sid_m_item)
        _count_group(["catalog_item_code"], sid_m_item, "ALL")
        _count_group(["commodity_code", "region_code"], sid_m_cmd)
        _count_group(["commodity_code"], sid_m_cmd, "ALL")
        _count_group(["category_slug", "region_code"], sid_m_cat)
        _count_group(["category_slug"], sid_m_cat, "ALL")

        # PLATFORM
        acc_p = np.zeros(H + 1, dtype=int)
        for wks in df_sub.groupby("vendor_id")["target_week"].unique():
            pres = np.zeros(H, dtype=int)
            pres[wks] = 1
            csum = np.concatenate([[0], np.cumsum(pres)])
            lo_idx = np.maximum(0, np.arange(H + 1) - 13)
            acc_p += ((csum[np.arange(H + 1)] - csum[lo_idx]) > 0).astype(int)
        out_mat[sid_m_plat] = acc_p

    _fill_13w_vendor_counts(act_tx[act_tx["source_type"] == "DEMO_TRANSACTION"], VENDORS_13W_DEMO)
    _fill_13w_vendor_counts(act_tx, VENDORS_13W_ALL)

    return DemandV2Panel(
        series=series,
        Y=Y,
        Y_demo=Y_demo,
        Y_sim=Y_sim,
        UNMET=UNMET,
        STOCKOUT=STOCKOUT,
        C=C,
        C_demo=C_demo,
        C_sim=C_sim,
        PRICE=PRICE,
        VENDORS_13W_DEMO=VENDORS_13W_DEMO,
        VENDORS_13W_ALL=VENDORS_13W_ALL,
        H=H,
        week0=week0,
        origin_t=origin_t,
        calendar=cal,
        meta=dict(
            manifest_v21=manifest,
            dim_items=dim_items,
            dim_products=dim_products,
            dim_vendors=dim_vendors,
            inventory_snapshot=inv_snap,
        ),
    )


def build_demand_v2_features(
    panel: DemandV2Panel,
    origins: list[int],
    min_history_weeks: int = 4,
    low_history_weeks: int = 13,
) -> pd.DataFrame:
    """Tính đặc trưng tại mọi mốc T ∈ origins chỉ dùng thông tin tuần <= T-1 (chống rò rỉ 100%)."""
    H = panel.H
    s = panel.series
    Y, C, C_demo, C_sim = panel.Y, panel.C, panel.C_demo, panel.C_sim
    start = s["start_week"].to_numpy(int)
    moq = s["moq_kg"].to_numpy(float)
    cal = panel.calendar

    frames = []
    with np.errstate(divide="ignore", invalid="ignore"):
        for T in origins:
            # Valid observed history strictly in [0, T-1]
            if T > 0:
                hist_slice = Y[:, :T]
                valid_weeks = np.sum(~np.isnan(hist_slice), axis=1)
                has_pos = np.any(np.nan_to_num(hist_slice, nan=0.0) > 0.0, axis=1)
            else:
                valid_weeks = np.zeros(len(s), dtype=int)
                has_pos = np.zeros(len(s), dtype=bool)

            hist_status = np.select(
                [(valid_weeks < min_history_weeks) | (~has_pos), valid_weeks < low_history_weeks],
                ["INSUFFICIENT_HISTORY", "LOW_HISTORY"],
                "OK",
            )

            rm26 = _win(Y, T - 26, T, np.nanmean)
            scale = np.maximum(np.nan_to_num(rm26, nan=0.0), np.maximum(moq, 1.0))
            rm4 = _win(Y, T - 4, T, np.nanmean)
            rm8 = _win(Y, T - 8, T, np.nanmean)
            rm13 = _win(Y, T - 13, T, np.nanmean)
            rstd8 = _win(Y, T - 8, T, np.nanstd)
            zero13 = _win(np.where(np.isnan(Y), np.nan, (Y == 0.0).astype(float)), T - 13, T, np.nanmean)
            lags = [_col(Y, T - k) for k in (1, 2, 3, 4)]

            p_last = _col(panel.PRICE, T - 1)
            p_mean26 = _win(panel.PRICE, T - 26, T, np.nanmean)
            price_rel26 = np.log(p_last / p_mean26)
            price_chg4 = np.log(p_last / _col(panel.PRICE, T - 5))

            stockout4 = _win(panel.STOCKOUT.astype(float), T - 4, T, np.nansum)
            unmet4 = _win(panel.UNMET, T - 4, T, np.nansum)
            req4 = _win(np.nan_to_num(Y), T - 4, T, np.nansum)
            unmet_share4 = np.divide(unmet4, req4, out=np.zeros_like(unmet4), where=req4 > 0)
            own_base_ly = _win(Y, T - 78, T - 52, np.nanmean)
            demo4 = _win(panel.Y_demo, T - 4, T, np.nansum)
            demo13 = _win(panel.Y_demo, T - 13, T, np.nansum)
            total13 = _win(Y, T - 13, T, np.nansum)
            recent_demo_share4 = np.divide(demo4, req4, out=np.zeros_like(demo4), where=req4 > 0)
            recent_demo_share13 = np.divide(demo13, total13, out=np.zeros_like(demo13), where=total13 > 0)

            v13_demo = panel.VENDORS_13W_DEMO[:, min(T, H)]
            v13_all = panel.VENDORS_13W_ALL[:, min(T, H)]

            for h in HORIZONS:
                t = T + h - 1
                com = C[:, T, h - 1] if T <= H else np.zeros(len(s))
                com_demo = C_demo[:, T, h - 1] if T <= H else np.zeros(len(s))
                com_sim = C_sim[:, T, h - 1] if T <= H else np.zeros(len(s))
                # Historical unbooked demand at the same lead time. Use target
                # weeks strictly before T, with the commitment at their own origin.
                residual_lo = max(h - 1, T - 13)
                residual_hi = T
                unbooked_median13 = np.full(len(s), np.nan)
                unbooked_mean4 = np.full(len(s), np.nan)
                if residual_lo < residual_hi:
                    residual_window = Y[:, residual_lo:residual_hi] - C[:, residual_lo - h + 1:residual_hi - h + 1, h - 1]
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore", category=RuntimeWarning)
                        unbooked_median13 = np.nanmedian(residual_window, axis=1)
                        unbooked_mean4 = np.nanmean(residual_window[:, -4:], axis=1)

                ly_t = _col(Y, t - 52)
                ly_mean3 = _win(Y, t - 53, t - 50, np.nanmean)
                ly_season = ly_mean3 / own_base_ly

                if T - 52 >= 0 and t - 52 < H:
                    c_ly = C[:, T - 52, h - 1]
                    d_ly = _col(Y, t - 52)
                    committed_share_ly = np.divide(
                        c_ly, d_ly, out=np.full_like(c_ly, np.nan), where=np.nan_to_num(d_ly) > 0
                    )
                else:
                    committed_share_ly = np.full(len(s), np.nan)

                cr = cal.loc[t]
                y = _col(Y, t) if t < H else np.full(len(s), np.nan)

                df = pd.DataFrame(
                    {
                        "series_id": s["series_id"].to_numpy(),
                        "scope": s["scope"].to_numpy(),
                        "level": s["level"].to_numpy(),
                        "vendor_id": s["vendor_id"].to_numpy(),
                        "series_code": s["series_code"].to_numpy(),
                        "catalog_item_code": s["catalog_item_code"].to_numpy(),
                        "commodity_code": s["commodity_code"].to_numpy(),
                        "category_slug": s["category_slug"].to_numpy(),
                        "region_code": s["region_code"].to_numpy(),
                        "origin": T,
                        "h": h,
                        "target_week": t,
                        "target_week_start": cr["week_start"],
                        "y": y,
                        "committed": com,
                        "committed_demo": com_demo,
                        "committed_sim": com_sim,
                        "scale": scale,
                        "rm4_raw": rm4,
                        "lag1": lags[0] / scale,
                        "lag2": lags[1] / scale,
                        "lag3": lags[2] / scale,
                        "lag4": lags[3] / scale,
                        "rm4": rm4 / scale,
                        "rm8": rm8 / scale,
                        "rm13": rm13 / scale,
                        "rm26": rm26 / scale,
                        "rstd8": rstd8 / scale,
                        "zero13": zero13,
                        "trend4_13": np.divide(rm4, rm13, out=np.full_like(rm4, np.nan), where=np.nan_to_num(rm13) > 0),
                        "ly_t": ly_t / scale,
                        "ly_mean3": ly_mean3 / scale,
                        "ly_season": ly_season,
                        "committed_n": com / scale,
                        "committed_share_ly": committed_share_ly,
                        "unbooked_median13": unbooked_median13 / scale,
                        "unbooked_mean4": unbooked_mean4 / scale,
                        "recent_demo_share4": recent_demo_share4,
                        "recent_demo_share13": recent_demo_share13,
                        "price_rel26": price_rel26,
                        "price_chg4": price_chg4,
                        "stockout4": stockout4,
                        "unmet_share4": unmet_share4,
                        "active_vendors_13w_demo": v13_demo,
                        "active_vendors_13w_all": v13_all,
                        "week_of_year": int(cr["week_of_year"]),
                        "month": int(cr["month"]),
                        "weeks_to_tet": int(cr["weeks_to_tet"]),
                        "is_tet_week": int(cr["is_tet_week"]),
                        "is_pre_tet": int(cr["is_pre_tet"]),
                        "is_holiday_week": int(cr["is_holiday_week"]),
                        "log_scale": np.log1p(scale),
                        "hist_weeks": valid_weeks,
                        "history_status": hist_status,
                    }
                )
                frames.append(df)

    out = pd.concat(frames, ignore_index=True)
    out = out.replace([np.inf, -np.inf], np.nan)
    out["resid_n"] = (out["y"] - out["committed"]) / out["scale"]
    return out


def _to_lgb(df: pd.DataFrame, cats: dict[str, list[str]]) -> pd.DataFrame:
    X = df[FEATURES_V2].copy()
    for c in CAT_FEATURES_V2:
        X[c] = pd.Categorical(X[c], categories=cats[c])
    return X


def _lgb_params(alpha: float, seed: int) -> dict[str, Any]:
    return dict(
        objective="quantile",
        alpha=alpha,
        metric="quantile",
        learning_rate=0.05,
        num_leaves=31,
        min_data_in_leaf=30,
        feature_fraction=0.85,
        bagging_fraction=0.8,
        bagging_freq=1,
        lambda_l2=1.0,
        num_threads=4,
        seed=seed,
        deterministic=True,
        force_col_wise=True,
        verbose=-1,
    )


def _baseline_points(panel: DemandV2Panel, df: pd.DataFrame) -> pd.DataFrame:
    Y = panel.Y
    sid = df["series_id"].to_numpy(int)
    T = df["origin"].to_numpy(int)
    t = df["target_week"].to_numpy(int)
    stack = np.column_stack([np.where(T - k >= 0, Y[sid, np.clip(T - k, 0, None)], np.nan) for k in range(1, 5)])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=RuntimeWarning)
        ma = np.nan_to_num(np.nanmean(stack, axis=1), nan=0.0)
    sn_col = t - 52
    sn = np.where(sn_col >= 0, Y[sid, np.clip(sn_col, 0, None)], np.nan)
    sn_fallback = np.isnan(sn)
    sn = np.where(sn_fallback, ma, sn)
    resid_median = df["unbooked_median13"].to_numpy(float) * df["scale"].to_numpy(float)
    committed = df["committed"].to_numpy(float)
    residual = np.where(np.isnan(resid_median), ma, committed + resid_median)
    return pd.DataFrame({"MA4": ma, "SeasonalNaive": sn, "ResidualMedian13": np.maximum(0.0, residual), "sn_used_ma4_fallback": sn_fallback}, index=df.index)


def _conformal_fit_v2(val: pd.DataFrame, pred: pd.DataFrame, target_cov: float = 0.80, min_n: int = 25) -> dict[str, dict]:
    y, s = val["y"].to_numpy(float), val["scale"].to_numpy(float)
    E = np.maximum(pred["p10"].to_numpy(float) - y, y - pred["p90"].to_numpy(float)) / s
    grp_hist = np.where(val["history_status"] == "OK", "OK", "LOW")
    g = pd.DataFrame({"scope": val["scope"].to_numpy(), "h": val["h"].to_numpy(int), "hg": grp_hist, "E": E})
    out: dict[str, dict] = {}
    for scope in ("VENDOR", "MARKET"):
        for h in HORIZONS:
            e_all = g.loc[(g["scope"] == scope) & (g["h"] == h), "E"].to_numpy()
            if len(e_all) == 0:
                e_all = g.loc[g["h"] == h, "E"].to_numpy()
            for hg in ("OK", "LOW"):
                e = g.loc[(g["scope"] == scope) & (g["h"] == h) & (g["hg"] == hg), "E"].to_numpy()
                e = e if len(e) >= min_n else e_all
                n = len(e)
                lvl = min(1.0, np.ceil((n + 1) * target_cov) / n)
                out[f"{scope}|{h}|{hg}"] = dict(adj=float(np.quantile(e, lvl, method="higher")), n=int(n))
    return out


def _conformal_apply_v2(df: pd.DataFrame, pred: pd.DataFrame, calib: dict[str, dict]) -> pd.DataFrame:
    hg = np.where(df["history_status"] == "OK", "OK", "LOW")
    adj = np.array([calib[f"{sc}|{h}|{g}"]["adj"] for sc, h, g in zip(df["scope"], df["h"], hg)]) * df["scale"].to_numpy(float)
    out = pred.copy()
    out["p10"] = np.maximum(pred["p10"] - adj, 0.0)
    out["p90"] = np.maximum(pred["p90"] + adj, out["p50"])
    out["p10"] = np.minimum(out["p10"], out["p50"])
    return out


def _baseline_qfit(val: pd.DataFrame, pts: pd.DataFrame) -> dict[str, tuple[float, float]]:
    out: dict[str, tuple[float, float]] = {}
    for m in ("MA4", "SeasonalNaive", "ResidualMedian13"):
        r = (val["y"].to_numpy(float) - pts[m].to_numpy(float)) / val["scale"].to_numpy(float)
        for scope in ("VENDOR", "MARKET"):
            for h in HORIZONS:
                mask = (val["scope"].to_numpy() == scope) & (val["h"].to_numpy(int) == h)
                rr = r[mask]
                if len(rr) == 0:
                    rr = r[val["h"].to_numpy(int) == h]
                out[f"{m}|{scope}|{h}"] = (float(np.quantile(rr, 0.1)), float(np.quantile(rr, 0.9)))
    return out


def _baseline_apply(df: pd.DataFrame, pts: pd.DataFrame, qfit: dict[str, tuple[float, float]]) -> dict[str, pd.DataFrame]:
    res = {}
    s = df["scale"].to_numpy(float)
    for m in ("MA4", "SeasonalNaive", "ResidualMedian13"):
        lo = np.array([qfit[f"{m}|{sc}|{h}"][0] for sc, h in zip(df["scope"], df["h"])])
        hi = np.array([qfit[f"{m}|{sc}|{h}"][1] for sc, h in zip(df["scope"], df["h"])])
        p50 = pts[m].to_numpy(float)
        res[m] = pd.DataFrame(
            {
                "p10": np.clip(np.minimum(p50 + lo * s, p50), 0.0, None),
                "p50": np.maximum(p50, 0.0),
                "p90": np.maximum(p50 + hi * s, np.maximum(p50, 0.0)),
            },
            index=df.index,
        )
    return res


def _lgb_predict(models: dict[float, lgb.Booster], df: pd.DataFrame, cats: dict[str, list[str]], rounds: dict[float, int] | None = None) -> pd.DataFrame:
    X = _to_lgb(df, cats)
    raw = np.column_stack([models[q].predict(X, num_iteration=(rounds or {}).get(q)) for q in QS])
    raw = np.sort(raw, axis=1)
    tot = df["committed"].to_numpy(float)[:, None] + df["scale"].to_numpy(float)[:, None] * raw
    tot = np.maximum(tot, 0.0)
    return pd.DataFrame({"p10": tot[:, 0], "p50": tot[:, 1], "p90": tot[:, 2]}, index=df.index)


def compute_vendor_inventory_reconciliation(
    panel: DemandV2Panel,
    forecast_df: pd.DataFrame,
) -> list[dict[str, Any]]:
    """Đối chiếu tồn kho tại mốc T cho Vendor, tuần đầu (h=1), chuỗi 'Tất cả vùng' (region=ALL).

    Quy tắc bắt buộc (Mục 4 & B3):
    - Chỉ đối chiếu tuần h=1, scope=VENDOR, level=ITEM, region=ALL.
    - Mỗi tồn kho chỉ tính đúng 1 lần, không nhân theo 3 miền.
    - Nếu không có dự báo riêng (p50 is null), hoặc cam kết tương lai thuộc dữ liệu mô phỏng
      không đối soát được với tồn kho vận hành thật -> trả trạng thái INSUFFICIENT_INVENTORY_DATA
      với thông báo "Chưa đủ dữ liệu đối chiếu tồn" (không trình bày thiếu hụt mô phỏng như cảnh báo vận hành thật).
    """
    inv = panel.meta["inventory_snapshot"]
    # Aggregate inventory per (vendor_id, catalog_item_code) — strictly once across all regions!
    inv_kg = inv[inv["sale_unit"] == "KG"].copy()
    inv_by_vi = (
        inv_kg.groupby(["vendor_id", "catalog_item_code"])
        .agg(
            on_hand_kg=("on_hand_qty", "sum"),
            reserved_kg=("reserved_qty", "sum"),
            available_kg=("available_qty", "sum"),
            active_reservation_kg=("active_reservation_qty", "sum"),
            sku_count=("sku", "nunique"),
        )
        .to_dict(orient="index")
    )

    h1_vendor_all = forecast_df[
        (forecast_df["scope"] == "VENDOR")
        & (forecast_df["level"] == "ITEM")
        & (forecast_df["region_code"] == "ALL")
        & (forecast_df["h"] == 1)
    ]

    rows: list[dict[str, Any]] = []
    for r in h1_vendor_all.itertuples(index=False):
        inv_info = inv_by_vi.get((r.vendor_id, r.catalog_item_code))
        p50 = None if pd.isna(r.p50) else float(r.p50)
        c_tot = float(r.committed_qty_kg)
        c_demo = float(r.committed_demo_qty_kg)
        c_sim = float(r.committed_sim_qty_kg)
        exp_add = max(0.0, p50 - c_tot) if p50 is not None else None

        if inv_info is None or p50 is None:
            status = "INSUFFICIENT_INVENTORY_DATA"
            shortfall = None
            note = "Chưa đủ dữ liệu đối chiếu tồn (thiếu dự báo riêng hoặc snapshot tồn kho)."
        elif c_sim > 0 or getattr(r, "has_simulated_data", False):
            # Simulated commitments cannot be reconciled directly as operational warehouse deficit!
            status = "INSUFFICIENT_INVENTORY_DATA"
            shortfall = None
            note = "Chưa đủ dữ liệu đối chiếu tồn (dự báo hoặc cam kết có thành phần mô phỏng PBL6)."
        else:
            avail = float(inv_info["available_kg"])
            active_res = float(inv_info["active_reservation_kg"])
            unreserved_committed = max(0.0, c_demo - active_res)
            required_additional = unreserved_committed + float(exp_add or 0.0)
            diff = required_additional - avail
            if diff > 1e-6:
                status = "LOW_STOCK_WARNING"
                shortfall = round(diff, 3)
                note = f"Tồn khả dụng ({avail:.1f} kg) thấp hơn nhu cầu chưa giữ chỗ + dự kiến thêm ({required_additional:.1f} kg)."
            else:
                status = "SUFFICIENT"
                shortfall = 0.0
                note = f"Tồn khả dụng ({avail:.1f} kg) đủ đáp ứng nhu cầu dự kiến tuần tới."

        rows.append(
            dict(
                vendor_id=r.vendor_id,
                catalog_item_code=r.catalog_item_code,
                origin_week=int(panel.origin_t),
                target_week=int(r.target_week),
                target_week_start=str(r.target_week_start),
                on_hand_kg=round(float(inv_info["on_hand_kg"]), 3) if inv_info else None,
                reserved_kg=round(float(inv_info["reserved_kg"]), 3) if inv_info else None,
                available_kg=round(float(inv_info["available_kg"]), 3) if inv_info else None,
                active_reservation_kg=round(float(inv_info["active_reservation_kg"]), 3) if inv_info else None,
                committed_demo_kg=round(c_demo, 3),
                committed_sim_kg=round(c_sim, 3),
                p50_kg=round(p50, 3) if p50 is not None else None,
                expected_additional_kg=round(exp_add, 3) if exp_add is not None else None,
                shortfall_kg=shortfall,
                inventory_status=status,
                inventory_note=note,
            )
        )
    return rows


def run_demand_v2_pipeline(
    data_dir: Path,
    out_dir: Path,
    seed: int = 20261221,
) -> dict[str, Any]:
    """Chạy toàn bộ pipeline AI-01 demand_v2: chuẩn bị -> train/val -> test cuốn chiếu 144..152 -> forecast 4 tuần."""
    out_dir.mkdir(parents=True, exist_ok=True)
    models_dir = out_dir / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    panel = build_demand_v2_panel(data_dir)
    H = panel.H
    origin_t = panel.origin_t

    # Verify our recomputed commitments match pre-saved V2.1 commitments at origins 144, 148, 152, 156!
    pre_c = pd.read_parquet(data_dir / "fact_commitments_v21.parquet")
    v_map = {
        (r.vendor_id, r.series_code, r.region_code): r.series_id
        for r in panel.series[(panel.series["scope"] == "VENDOR") & (panel.series["region_code"] != "ALL")].itertuples(index=False)
    }
    m_map = {
        (r.series_code, r.region_code): r.series_id
        for r in panel.series[(panel.series["scope"] == "MARKET") & (panel.series["level"] == "ITEM") & (panel.series["region_code"] != "ALL")].itertuples(index=False)
    }
    max_commit_recon_diff = 0.0
    for row in pre_c.itertuples(index=False):
        if row.scope == "VENDOR":
            sid = v_map.get((row.vendor_id, row.catalog_item_code, row.region_code))
        else:
            sid = m_map.get((row.catalog_item_code, row.region_code))
        if sid is not None:
            recomp = float(panel.C[sid, int(row.origin_week), int(row.horizon_h) - 1])
            max_commit_recon_diff = max(max_commit_recon_diff, abs(recomp - float(row.committed_qty_kg)))
    if max_commit_recon_diff > 1e-4:
        raise RuntimeError(f"Commitment reconciliation mismatch vs V2.1: {max_commit_recon_diff}")

    # Build features for Train / Val / Test / Final / Future
    # Use step=2 origins for dense training (<128 -> origins 12..126) for speed + rich coverage; exact origins for val/test/future!
    train1_origins = list(range(12, 127, 2))
    val_origins = list(range(128, 141))       # T = 128..140 -> target_week <= 143
    train2_origins = list(range(12, 143, 2))  # target_week < 144
    test_origins = list(range(144, 153))      # 9 rolling origins: T = 144..152 -> target_week <= 155
    train3_origins = list(range(12, 155, 2))  # target_week <= 155

    f_train1 = build_demand_v2_features(panel, train1_origins)
    f_train1 = f_train1[(f_train1["target_week"] < 128) & (f_train1["history_status"] != "INSUFFICIENT_HISTORY") & f_train1["y"].notna()].reset_index(drop=True)

    f_val = build_demand_v2_features(panel, val_origins)
    f_val = f_val[(f_val["target_week"] < 144) & (f_val["history_status"] != "INSUFFICIENT_HISTORY") & f_val["y"].notna()].reset_index(drop=True)

    f_train2 = build_demand_v2_features(panel, train2_origins)
    f_train2 = f_train2[(f_train2["target_week"] < 144) & (f_train2["history_status"] != "INSUFFICIENT_HISTORY") & f_train2["y"].notna()].reset_index(drop=True)

    f_test_all = build_demand_v2_features(panel, test_origins)
    f_test = f_test_all[(f_test_all["target_week"] < H) & (f_test_all["history_status"] != "INSUFFICIENT_HISTORY") & f_test_all["y"].notna()].reset_index(drop=True)

    f_train3 = build_demand_v2_features(panel, train3_origins)
    f_train3 = f_train3[(f_train3["target_week"] < H) & (f_train3["history_status"] != "INSUFFICIENT_HISTORY") & f_train3["y"].notna()].reset_index(drop=True)

    f_future = build_demand_v2_features(panel, [origin_t])

    # Strict split temporal assertions
    assert f_train1["target_week"].max() < 128
    assert f_val["target_week"].max() < 144
    assert f_train2["target_week"].max() < 144
    assert f_test["target_week"].max() <= H - 1
    assert f_train3["target_week"].max() <= H - 1

    cats = {c: sorted(panel.series[c].dropna().astype(str).unique().tolist()) for c in CAT_FEATURES_V2}

    # Stage 1: Fit LightGBM with early stopping on Validation
    Xtr1, Xva = _to_lgb(f_train1, cats), _to_lgb(f_val, cats)
    models_s1: dict[float, lgb.Booster] = {}
    best_rounds: dict[float, int] = {}
    for q in QS:
        dtr = lgb.Dataset(Xtr1, f_train1["resid_n"], categorical_feature=CAT_FEATURES_V2, free_raw_data=False)
        dva = lgb.Dataset(Xva, f_val["resid_n"], reference=dtr, categorical_feature=CAT_FEATURES_V2)
        m = lgb.train(
            _lgb_params(q, seed),
            dtr,
            num_boost_round=600,
            valid_sets=[dva],
            callbacks=[lgb.early_stopping(50, verbose=False)],
        )
        models_s1[q] = m
        best_rounds[q] = max(20, int(m.best_iteration or m.current_iteration()))

    val_lgb_raw = _lgb_predict(models_s1, f_val, cats, best_rounds)
    cqr_calib = _conformal_fit_v2(f_val, val_lgb_raw, target_cov=0.80)
    val_lgb_cal = _conformal_apply_v2(f_val, val_lgb_raw, cqr_calib)

    val_bpts = _baseline_points(panel, f_val)
    b_qfit = _baseline_qfit(f_val, val_bpts)
    val_bquant = _baseline_apply(f_val, val_bpts, b_qfit)

    # Select best method per (scope, level, h) strictly on Validation (lowest Pinball_mean, tie-break WAPE)
    val_methods = {
        "LightGBM_Quantile": val_lgb_cal,
        "MA4": val_bquant["MA4"],
        "SeasonalNaive": val_bquant["SeasonalNaive"],
        "ResidualMedian13": val_bquant["ResidualMedian13"],
    }
    selected_methods: dict[str, dict[str, Any]] = {}
    for (sc, lv, h), g_idx in f_val.groupby(["scope", "level", "h"]).groups.items():
        best_name = "LightGBM_Quantile"
        best_key = (float("inf"), float("inf"))
        candidates = {}
        for mname, mpred in val_methods.items():
            sub = pd.concat([f_val.loc[g_idx, ["y"]], mpred.loc[g_idx]], axis=1)
            sc_m = score_frame(sub)
            candidates[mname] = {
                "Pinball_mean": round(sc_m["Pinball_mean"], 4),
                "WAPE": round(sc_m["WAPE"], 4) if sc_m["WAPE"] is not None else None,
                "MAE": round(sc_m["MAE"], 4),
                "Coverage": round(sc_m["Coverage_P10_P90"], 4),
            }
            cmp_key = (sc_m["Pinball_mean"], sc_m["WAPE"] if sc_m["WAPE"] is not None else float("inf"))
            if cmp_key < best_key:
                best_key = cmp_key
                best_name = mname
        selected_methods[f"{sc}|{lv}|{int(h)}"] = {
            "selected": best_name,
            "validationCandidates": candidates,
        }

    # Stage 2: Retrain on target_week < 144 & evaluate on 9 rolling test origins (144..152)
    Xtr2 = _to_lgb(f_train2, cats)
    models_s2: dict[float, lgb.Booster] = {}
    for q in QS:
        dtr2 = lgb.Dataset(Xtr2, f_train2["resid_n"], categorical_feature=CAT_FEATURES_V2)
        models_s2[q] = lgb.train(_lgb_params(q, seed), dtr2, num_boost_round=best_rounds[q])

    test_lgb_cal = _conformal_apply_v2(f_test, _lgb_predict(models_s2, f_test, cats), cqr_calib)
    test_bpts = _baseline_points(panel, f_test)
    test_bquant = _baseline_apply(f_test, test_bpts, b_qfit)

    # Assemble Selected predictions on test set
    sel_p10 = np.zeros(len(f_test), dtype=float)
    sel_p50 = np.zeros(len(f_test), dtype=float)
    sel_p90 = np.zeros(len(f_test), dtype=float)
    sel_name_col = []
    for i, r in enumerate(f_test[["scope", "level", "h"]].itertuples(index=False)):
        mname = selected_methods.get(f"{r.scope}|{r.level}|{int(r.h)}", {}).get("selected", "LightGBM_Quantile")
        src = test_lgb_cal if mname == "LightGBM_Quantile" else test_bquant[mname]
        sel_p10[i] = src["p10"].iat[i]
        sel_p50[i] = src["p50"].iat[i]
        sel_p90[i] = src["p90"].iat[i]
        sel_name_col.append(mname)

    test_eval_frames = []
    for mname, mpred in [
        ("Selected", pd.DataFrame({"p10": sel_p10, "p50": sel_p50, "p90": sel_p90}, index=f_test.index)),
        ("LightGBM_Quantile", test_lgb_cal),
        ("MA4", test_bquant["MA4"]),
        ("SeasonalNaive", test_bquant["SeasonalNaive"]),
        ("ResidualMedian13", test_bquant["ResidualMedian13"]),
    ]:
        tdf = f_test[
            ["series_id", "scope", "level", "vendor_id", "series_code", "catalog_item_code", "category_slug", "region_code", "origin", "h", "target_week", "history_status", "y", "committed"]
        ].copy()
        tdf["method"] = mname
        tdf["p10"] = mpred["p10"].to_numpy()
        tdf["p50"] = mpred["p50"].to_numpy()
        tdf["p90"] = mpred["p90"].to_numpy()
        test_eval_frames.append(tdf)
    test_eval_df = pd.concat(test_eval_frames, ignore_index=True)

    # Compute comprehensive metrics summary separately for VENDOR & MARKET
    def _scope_metrics(df_s: pd.DataFrame, scope_name: str) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for mname, mg in df_s.groupby("method"):
            # Primary item x region evaluation (excluding aggregate levels so they don't distort item WAPE)
            mg_item_reg = mg[(mg["level"] == "ITEM") & (mg["region_code"] != "ALL")]
            overall = score_frame(mg_item_reg) if not mg_item_reg.empty else score_frame(mg)
            by_h = {str(int(h)): score_frame(g) for h, g in mg_item_reg.groupby("h")}
            by_region = {str(reg): score_frame(g) for reg, g in mg_item_reg.groupby("region_code")}
            by_level = {str(lv): score_frame(g) for lv, g in mg.groupby("level")}
            by_hist = {str(hs): score_frame(g) for hs, g in mg_item_reg.groupby("history_status")}
            by_cat = {str(cat): score_frame(g) for cat, g in mg_item_reg.groupby("category_slug")}
            entry = {
                "overallItemRegion": overall,
                "byHorizon": by_h,
                "byRegion": by_region,
                "byLevel": by_level,
                "byHistoryStatus": by_hist,
                "byCategory": by_cat,
            }
            if scope_name == "VENDOR" and not mg_item_reg.empty:
                per_vendor_mae = mg_item_reg.groupby("vendor_id").apply(
                    lambda g: float(np.abs(g["y"] - g["p50"]).mean()), include_groups=False
                )
                entry["equalWeightVendorMeanMAE"] = float(per_vendor_mae.mean())
                entry["zeroActualRate"] = float((mg_item_reg["y"] == 0).mean())
            out[mname] = entry
        return out

    eval_summary = {
        "evaluatedAtOriginRange": [int(min(test_origins)), int(max(test_origins))],
        "testOriginsCount": len(test_origins),
        "testExcludedInsufficientCount": int((f_test_all["history_status"] == "INSUFFICIENT_HISTORY").sum()),
        "testEvaluatedRowCount": int(len(f_test)),
        "seasonalNaiveFallbackRate": float(test_bpts["sn_used_ma4_fallback"].mean()),
        "bestBoostRounds": {str(k): v for k, v in best_rounds.items()},
        "selectedMethodsByScopeLevelH": selected_methods,
        "VENDOR": _scope_metrics(test_eval_df[test_eval_df["scope"] == "VENDOR"], "VENDOR"),
        "MARKET": _scope_metrics(test_eval_df[test_eval_df["scope"] == "MARKET"], "MARKET"),
    }

    # Detailed breakdown CSV
    breakdown_rows = []
    for (mname, sc, lv, h, reg), g in test_eval_df.groupby(["method", "scope", "level", "h", "region_code"]):
        breakdown_rows.append({"method": mname, "scope": sc, "level": lv, "h": int(h), "region_code": reg, **score_frame(g)})
    breakdown_df = pd.DataFrame(breakdown_rows)

    # Stage 3: Final training on all valid rows <= 155 & 4-week forecast at origin_t = 156
    Xtr3 = _to_lgb(f_train3, cats)
    models_final: dict[float, lgb.Booster] = {}
    for q in QS:
        dtr3 = lgb.Dataset(Xtr3, f_train3["resid_n"], categorical_feature=CAT_FEATURES_V2)
        models_final[q] = lgb.train(_lgb_params(q, seed), dtr3, num_boost_round=best_rounds[q])
        models_final[q].save_model(str(models_dir / f"lgb_q{int(q * 100)}.txt"))

    fut_lgb_cal = _conformal_apply_v2(f_future, _lgb_predict(models_final, f_future, cats), cqr_calib)
    fut_bpts = _baseline_points(panel, f_future)
    fut_bquant = _baseline_apply(f_future, fut_bpts, b_qfit)

    # Assemble final 4-week forecast rows (including INSUFFICIENT_HISTORY -> null quantiles + UNSUPPORTED_UNIT non-kg!)
    series_lookup = panel.series.set_index("series_id").to_dict(orient="index")
    forecast_rows: list[dict[str, Any]] = []
    for i, r in enumerate(f_future.itertuples(index=False)):
        sm = series_lookup[int(r.series_id)]
        hs = str(r.history_status)
        mname = selected_methods.get(f"{r.scope}|{r.level}|{int(r.h)}", {}).get("selected", "LightGBM_Quantile")
        src = fut_lgb_cal if mname == "LightGBM_Quantile" else fut_bquant[mname]

        if hs == "INSUFFICIENT_HISTORY":
            p10 = p50 = p90 = None
            lgb_p50 = None
            exp_add = None
            method_used = "NONE_INSUFFICIENT_HISTORY"
        else:
            p10 = round(float(src["p10"].iat[i]), 3)
            p50 = round(float(src["p50"].iat[i]), 3)
            p90 = round(float(src["p90"].iat[i]), 3)
            lgb_p50 = round(float(fut_lgb_cal["p50"].iat[i]), 3)
            exp_add = round(max(0.0, p50 - float(r.committed)), 3)
            method_used = mname

        rm4_val = None if pd.isna(r.rm4_raw) else round(float(r.rm4_raw), 3)
        trend_diff = round(p50 - rm4_val, 3) if (p50 is not None and rm4_val is not None) else None
        trend_pct = round((p50 - rm4_val) / rm4_val * 100.0, 2) if (p50 is not None and rm4_val is not None and rm4_val > 0) else None

        v13_demo = int(r.active_vendors_13w_demo)
        v13_all = int(r.active_vendors_13w_all)

        # Compute simulated share of this series' history
        hist_demo_sum = float(panel.Y_demo[int(r.series_id)].sum())
        hist_sim_sum = float(panel.Y_sim[int(r.series_id)].sum())
        hist_tot = hist_demo_sum + hist_sim_sum
        sim_share_pct = round(hist_sim_sum / hist_tot * 100.0, 2) if hist_tot > 0 else 0.0

        forecast_rows.append(
            dict(
                scope=r.scope,
                level=r.level,
                vendor_id=None if r.vendor_id == "MARKET_ALL" else r.vendor_id,
                vendor_name=sm["vendor_name"],
                series_code=r.series_code,
                series_name=sm["series_name"],
                catalog_item_code=None if str(r.catalog_item_code).startswith("__AGG_") else r.catalog_item_code,
                commodity_code=None if str(r.commodity_code).startswith("__AGG_") else r.commodity_code,
                category_slug=None if str(r.category_slug).startswith("__AGG_") else r.category_slug,
                region_code=r.region_code,
                sale_unit="KG",
                sku_list=sm["sku_list"],
                origin_week=int(origin_t),
                origin_week_start=panel.calendar.loc[origin_t, "week_start"],
                h=int(r.h),
                target_week=int(r.target_week),
                target_week_start=str(r.target_week_start),
                valid_history_weeks=int(r.hist_weeks),
                contributing_vendors_13w_demo=v13_demo,
                contributing_vendors_13w_all=v13_all,
                status=hs,
                status_reason=(
                    "Chuỗi có dưới 4 tuần hoạt động hợp lệ hoặc chưa phát sinh lượng đặt dương."
                    if hs == "INSUFFICIENT_HISTORY"
                    else (
                        "Chuỗi có 4–12 tuần lịch sử hợp lệ; áp dụng hiệu chỉnh khoảng cho lịch sử ngắn."
                        if hs == "LOW_HISTORY"
                        else "Đủ lịch sử (≥ 13 tuần hoạt động hợp lệ)."
                    )
                ),
                committed_qty_kg=round(float(r.committed), 3),
                committed_demo_qty_kg=round(float(r.committed_demo), 3),
                committed_sim_qty_kg=round(float(r.committed_sim), 3),
                p10=p10,
                p50=p50,
                p90=p90,
                lgb_p50=lgb_p50,
                expected_additional_kg=exp_add,
                recent_4w_avg_kg=rm4_val,
                trend_diff_kg=trend_diff,
                trend_pct=trend_pct,
                method=method_used,
                simulated_share_pct=sim_share_pct,
                has_simulated_data=bool(hist_sim_sum > 0 or float(r.committed_sim) > 0),
            )
        )

    # Add explicit UNSUPPORTED_UNIT rows for the 7 non-KG items (MARKET + active VENDOR listings)
    dim_items = panel.meta["dim_items"]
    dim_products = panel.meta["dim_products"]
    dim_vendors = panel.meta["dim_vendors"]
    vname_map = dict(zip(dim_vendors["vendor_id"], dim_vendors["display_name"]))
    non_kg_items = dim_items[~dim_items["forecast_eligible"].astype(bool)]

    for it in non_kg_items.itertuples(index=False):
        for reg in (*REGIONS, "ALL"):
            for h in HORIZONS:
                tw = origin_t + h - 1
                forecast_rows.append(
                    dict(
                        scope="MARKET",
                        level="ITEM",
                        vendor_id=None,
                        vendor_name="Thị trường toàn sàn",
                        series_code=it.catalog_item_code,
                        series_name=it.product_name,
                        catalog_item_code=it.catalog_item_code,
                        commodity_code=it.commodity_code,
                        category_slug=it.category_slug,
                        region_code=reg,
                        sale_unit=it.sale_unit,
                        sku_list="",
                        origin_week=int(origin_t),
                        origin_week_start=panel.calendar.loc[origin_t, "week_start"],
                        h=int(h),
                        target_week=int(tw),
                        target_week_start=str(panel.calendar.loc[tw, "week_start"]),
                        valid_history_weeks=0,
                        contributing_vendors_13w_demo=0,
                        contributing_vendors_13w_all=0,
                        status="UNSUPPORTED_UNIT",
                        status_reason=f"Đơn vị {it.sale_unit}: {it.exclude_reason}",
                        committed_qty_kg=0.0,
                        committed_demo_qty_kg=0.0,
                        committed_sim_qty_kg=0.0,
                        p10=None,
                        p50=None,
                        p90=None,
                        lgb_p50=None,
                        expected_additional_kg=None,
                        recent_4w_avg_kg=None,
                        trend_diff_kg=None,
                        trend_pct=None,
                        method="UNSUPPORTED_UNIT",
                        simulated_share_pct=0.0,
                        has_simulated_data=False,
                    )
                )

        # Vendor-level UNSUPPORTED_UNIT rows for active vendors selling this non-kg item
        v_prods = dim_products[(dim_products["is_public"].astype(bool)) & (dim_products["catalog_item_code"] == it.catalog_item_code)]
        for vid, g in v_prods.groupby("vendor_id"):
            skus = "|".join(sorted(g["sku"].unique()))
            for reg in (*REGIONS, "ALL"):
                for h in HORIZONS:
                    tw = origin_t + h - 1
                    forecast_rows.append(
                        dict(
                            scope="VENDOR",
                            level="ITEM",
                            vendor_id=vid,
                            vendor_name=vname_map.get(vid, ""),
                            series_code=it.catalog_item_code,
                            series_name=it.product_name,
                            catalog_item_code=it.catalog_item_code,
                            commodity_code=it.commodity_code,
                            category_slug=it.category_slug,
                            region_code=reg,
                            sale_unit=it.sale_unit,
                            sku_list=skus,
                            origin_week=int(origin_t),
                            origin_week_start=panel.calendar.loc[origin_t, "week_start"],
                            h=int(h),
                            target_week=int(tw),
                            target_week_start=str(panel.calendar.loc[tw, "week_start"]),
                            valid_history_weeks=0,
                            contributing_vendors_13w_demo=0,
                            contributing_vendors_13w_all=0,
                            status="UNSUPPORTED_UNIT",
                            status_reason=f"Đơn vị {it.sale_unit}: {it.exclude_reason}",
                            committed_qty_kg=0.0,
                            committed_demo_qty_kg=0.0,
                            committed_sim_qty_kg=0.0,
                            p10=None,
                            p50=None,
                            p90=None,
                            lgb_p50=None,
                            expected_additional_kg=None,
                            recent_4w_avg_kg=None,
                            trend_diff_kg=None,
                            trend_pct=None,
                            method="UNSUPPORTED_UNIT",
                            simulated_share_pct=0.0,
                            has_simulated_data=False,
                        )
                    )

    forecast_df = pd.DataFrame(forecast_rows)

    # Export 12-week history (weeks H-12 .. H-1 = 144..155) for every KG series so UI charts match training exactly!
    hist_start_w = max(0, H - 12)
    history_rows: list[dict[str, Any]] = []
    for r in panel.series.itertuples(index=False):
        sid = int(r.series_id)
        for w in range(hist_start_w, H):
            y_val = panel.Y[sid, w]
            history_rows.append(
                dict(
                    scope=r.scope,
                    level=r.level,
                    vendor_id=None if r.vendor_id == "MARKET_ALL" else r.vendor_id,
                    series_code=r.series_code,
                    region_code=r.region_code,
                    week_index=int(w),
                    week_start=str(panel.calendar.loc[w, "week_start"]),
                    ordered_qty_kg=None if np.isnan(y_val) else round(float(y_val), 3),
                    demo_qty_kg=round(float(panel.Y_demo[sid, w]), 3),
                    sim_qty_kg=round(float(panel.Y_sim[sid, w]), 3),
                    unmet_qty_kg=round(float(panel.UNMET[sid, w]), 3),
                    stockout_flag=bool(panel.STOCKOUT[sid, w]),
                )
            )
    history_df = pd.DataFrame(history_rows)

    # Vendor inventory reconciliation at T=156 (VENDOR / ITEM / ALL / h=1)
    inv_recon_rows = compute_vendor_inventory_reconciliation(panel, forecast_df)

    # Quantile & integrity assertions (block publication on ANY violation!)
    valid_q = forecast_df[forecast_df["p50"].notna()]
    checks = {
        "commitment_reconciled_with_v21": max_commit_recon_diff <= 1e-4,
        "quantiles_non_negative": bool(((valid_q["p10"] >= -1e-9) & (valid_q["p50"] >= -1e-9) & (valid_q["p90"] >= -1e-9)).all()),
        "quantiles_ordered": bool(((valid_q["p10"] <= valid_q["p50"] + 1e-9) & (valid_q["p50"] <= valid_q["p90"] + 1e-9)).all()),
        "insufficient_and_unsupported_have_null_quantiles": bool(
            forecast_df.loc[forecast_df["status"].isin(["INSUFFICIENT_HISTORY", "UNSUPPORTED_UNIT"]), ["p10", "p50", "p90"]].isna().all().all()
        ),
        "vendor_item_region_rows_match": int(
            len(forecast_df[(forecast_df["scope"] == "VENDOR") & (forecast_df["level"] == "ITEM") & (forecast_df["region_code"] != "ALL") & (forecast_df["sale_unit"] == "KG")])
        ) == 4 * len(v_map),
        "market_item_region_rows_match": int(
            len(forecast_df[(forecast_df["scope"] == "MARKET") & (forecast_df["level"] == "ITEM") & (forecast_df["region_code"] != "ALL") & (forecast_df["sale_unit"] == "KG")])
        ) == 4 * len(m_map),
        "complete_four_week_series": bool(
            (forecast_df.groupby(["scope", "level", "vendor_id", "series_code", "region_code"], dropna=False)["h"].agg(["size", "nunique"]) == 4).all().all()
        ),
        "test_origins_9_complete": len(test_origins) == 9,
        "horizons_1_to_4_only": set(forecast_df["h"].unique()) == {1, 2, 3, 4},
    }

    # Write outputs
    test_eval_df.to_parquet(out_dir / "eval_test_predictions.parquet", index=False)
    breakdown_df.to_csv(out_dir / "eval_metrics_breakdown.csv", index=False)
    (out_dir / "eval_metrics_summary.json").write_text(json.dumps(eval_summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    forecast_df.to_parquet(out_dir / "forecast_4w.parquet", index=False)
    history_df.to_parquet(out_dir / "history_12w.parquet", index=False)

    # JSON exports (replace NaN with null cleanly for NestJS/Prisma ingestion)
    (out_dir / "forecast_4w.json").write_text(
        forecast_df.to_json(orient="records", force_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (out_dir / "history_12w.json").write_text(
        history_df.to_json(orient="records", force_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (out_dir / "vendor_inventory_reconciliation.json").write_text(
        json.dumps(inv_recon_rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (models_dir / "model_meta.json").write_text(
        json.dumps(
            {
                "features": FEATURES_V2,
                "catFeatures": CAT_FEATURES_V2,
                "categories": cats,
                "bestRounds": {str(k): v for k, v in best_rounds.items()},
                "cqrCalibration": cqr_calib,
                "baselineQuantileCalibration": b_qfit,
                "selectedMethods": selected_methods,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    out_files = [
        "eval_test_predictions.parquet",
        "eval_metrics_breakdown.csv",
        "eval_metrics_summary.json",
        "forecast_4w.parquet",
        "forecast_4w.json",
        "history_12w.parquet",
        "history_12w.json",
        "vendor_inventory_reconciliation.json",
        "models/lgb_q10.txt",
        "models/lgb_q50.txt",
        "models/lgb_q90.txt",
        "models/model_meta.json",
    ]
    checksums = {f: _file_sha256(out_dir / f) for f in out_files}

    run_manifest = {
        "runType": "AI01_DEMAND_V2",
        "modelVersion": "demand-v2-lgbm-quantile-1.1.0",
        "datasetVersion": panel.meta["manifest_v21"]["version"],
        "datasetInputDigest": panel.meta["manifest_v21"]["inputDigest"],
        "seed": int(seed),
        "timezone": "Asia/Ho_Chi_Minh",
        "originWeekIndex": int(origin_t),
        "originWeekStart": str(panel.calendar.loc[origin_t, "week_start"]),
        "historyWeek0": str(panel.week0.isoformat()),
        "historyWeekLast": str(panel.calendar.loc[H - 1, "week_start"]),
        "forecastTargetWeeks": [str(panel.calendar.loc[origin_t + h - 1, "week_start"]) for h in HORIZONS],
        "counts": {
            "totalForecastRows": int(len(forecast_df)),
            "vendorItemRegionKgRows": int(
                len(forecast_df[(forecast_df["scope"] == "VENDOR") & (forecast_df["level"] == "ITEM") & (forecast_df["region_code"] != "ALL") & (forecast_df["sale_unit"] == "KG")])
            ),
            "vendorItemAllKgRows": int(
                len(forecast_df[(forecast_df["scope"] == "VENDOR") & (forecast_df["level"] == "ITEM") & (forecast_df["region_code"] == "ALL") & (forecast_df["sale_unit"] == "KG")])
            ),
            "marketItemRegionKgRows": int(
                len(forecast_df[(forecast_df["scope"] == "MARKET") & (forecast_df["level"] == "ITEM") & (forecast_df["region_code"] != "ALL") & (forecast_df["sale_unit"] == "KG")])
            ),
            "unsupportedUnitRows": int((forecast_df["status"] == "UNSUPPORTED_UNIT").sum()),
            "insufficientHistoryRows": int((forecast_df["status"] == "INSUFFICIENT_HISTORY").sum()),
            "lowHistoryRows": int((forecast_df["status"] == "LOW_HISTORY").sum()),
            "okRows": int((forecast_df["status"] == "OK").sum()),
            "history12wRows": int(len(history_df)),
            "inventoryReconRows": int(len(inv_recon_rows)),
        },
        "checks": checks,
        "allChecksPassed": all(checks.values()),
        "metricsHeadline": {
            "VENDOR_Selected": eval_summary["VENDOR"].get("Selected", {}).get("overallItemRegion"),
            "VENDOR_LightGBM": eval_summary["VENDOR"].get("LightGBM_Quantile", {}).get("overallItemRegion"),
            "VENDOR_MA4": eval_summary["VENDOR"].get("MA4", {}).get("overallItemRegion"),
            "VENDOR_SeasonalNaive": eval_summary["VENDOR"].get("SeasonalNaive", {}).get("overallItemRegion"),
            "MARKET_Selected": eval_summary["MARKET"].get("Selected", {}).get("overallItemRegion"),
            "MARKET_LightGBM": eval_summary["MARKET"].get("LightGBM_Quantile", {}).get("overallItemRegion"),
            "MARKET_MA4": eval_summary["MARKET"].get("MA4", {}).get("overallItemRegion"),
            "MARKET_SeasonalNaive": eval_summary["MARKET"].get("SeasonalNaive", {}).get("overallItemRegion"),
        },
        "outputChecksums": checksums,
    }
    (out_dir / "run_manifest.json").write_text(json.dumps(run_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return run_manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Kaggri Trade AI-01 Demand V2 Forecasting Pipeline")
    root = Path(__file__).resolve().parents[1]
    parser.add_argument("--data-dir", type=Path, default=root / "data" / "v2_1_156w")
    parser.add_argument("--out-dir", type=Path, default=root / "outputs" / "ai01_demand_v2")
    parser.add_argument("--seed", type=int, default=20261221)
    args = parser.parse_args()
    manifest = run_demand_v2_pipeline(args.data_dir, args.out_dir, args.seed)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    if not manifest["allChecksPassed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
