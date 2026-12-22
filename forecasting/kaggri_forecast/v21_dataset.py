"""Bộ sinh dữ liệu thực nghiệm Kaggri Trade Data V2.1 cho AI-01 (hai phạm vi MARKET và VENDOR).

Đặc điểm chuẩn hóa V2.1:
1. Múi giờ chuẩn Asia/Ho_Chi_Minh cho mọi timestamp; phân biệt rõ ngày thuần (YYYY-MM-DD) với timestamp UTC.
   Tuần bắt đầu thứ Hai 00:00 giờ Việt Nam.
2. Đủ điều kiện dự báo quyết định ở cấp (catalog_item_code, sale_unit == 'KG'): 54 mã kg + 7 mã ngoài kg có lý do.
3. Không gán mặc định địa chỉ chưa ánh xạ vào CENTRAL; cách ly UNMAPPED kèm khóa nguồn (không PII) và đối chiếu riêng kg bị loại.
4. Không dùng delivered_at hay ép tuần tương lai về 155 cho target_week. Dùng ngày dự kiến biết tại thời điểm đặt
   (created + preorder_lead_days_snapshot nếu đặt trước -> created_week với cờ fallback).
5. Tách biệt rõ ordered_qty_kg, delivered_qty_kg (chỉ khi có bằng chứng giao), cancelled_qty_kg, open_pending_qty_kg và unmet_qty_kg.
6. Dựng đồng thời MARKET (catalog_item_code x region_code x week) và VENDOR (vendor_id x catalog_item_code x region_code x week)
   từ CÙNG MỘT tập dòng đã khử trùng -> bảo đảm đẳng thức tổng kg quan sát và tổng cam kết giữa hai phạm vi.
7. Xuất bảng cam kết (commitments) theo mốc T và tầm h=1..4 không rò rỉ tương lai, hỗ trợ đơn đặt trước cho tuần T..T+3.
8. Tách 3 loại độ phủ nhà cung cấp (13 tuần trước T có đơn hợp lệ): nguồn demo riêng và bộ có mô phỏng; không dùng số tin đang bán
   hoặc Vendor mô phỏng để vượt ngưỡng công bố 3 Vendor dữ liệu thật.
9. Gắn nhãn rành mạch giá tham chiếu trực tiếp (DIRECT_OBSERVATION) vs kéo dài (CARRIED_FORWARD) vs chuyển vùng (CROSS_REGION_PROXY),
   không đếm tuần dùng lại thành quan sát độc lập.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from .domain import CATEGORY_PROFILES, HOLIDAYS, TET_DATES

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
V21_N_WEEKS = 156
V21_REGIONS = ["NORTH", "CENTRAL", "SOUTH"]
V21_REGION_MARKET_MULT = {"NORTH": 1.00, "CENTRAL": 0.92, "SOUTH": 1.14}
V21_REGION_PRICE_MULT = {"NORTH": 1.03, "CENTRAL": 0.96, "SOUTH": 1.00}
V21_HORIZONS = (1, 2, 3, 4)


def parse_vn_date(val: date | datetime | str | pd.Timestamp | None) -> date | None:
    """Chuyển đổi an toàn sang ngày theo lịch Asia/Ho_Chi_Minh.

    - Nếu chuỗi là ngày thuần 'YYYY-MM-DD' (10 ký tự) hoặc đối tượng date (không phải datetime): giữ nguyên, KHÔNG dịch múi giờ.
    - Nếu là timestamp ISO/datetime có giờ/UTC: quy đổi sang Asia/Ho_Chi_Minh rồi lấy .date().
    """
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=ZoneInfo("UTC"))
        return dt.astimezone(VN_TZ).date()
    if isinstance(val, date):
        return val
    s = str(val).strip()
    if not s:
        return None
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        return date.fromisoformat(s)
    ts = pd.Timestamp(s)
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    return ts.tz_convert(VN_TZ).date()


def vn_monday(d: date) -> date:
    """Trả về thứ Hai đầu tuần (ISO weekday Monday) chứa ngày d."""
    return d - timedelta(days=d.weekday())


def week_index_from_vn_date(d: date, week0: date) -> int:
    return (vn_monday(d) - week0).days // 7


def week_start_from_index(idx: int, week0: date) -> date:
    return week0 + timedelta(weeks=int(idx))


def target_date_at_checkout(order: dict, created_date: date) -> tuple[date, str]:
    """Use only the lead time captured on this order at checkout."""
    days = int(order.get("preorder_lead_days_snapshot") or 0)
    if order.get("checkout_type") == "PREORDER" and 1 <= days <= 365:
        return created_date + timedelta(days=days), "PREORDER_LEAD_DAYS_SNAPSHOT"
    return created_date, "CREATED_WEEK_FALLBACK"


def build_v21_calendar(week0: date, n_weeks: int = V21_N_WEEKS, extra_horizon_weeks: int = 4) -> pd.DataFrame:
    tet_weeks = np.array([week_index_from_vn_date(d, week0) for d in TET_DATES])
    rows = []
    for w in range(n_weeks + extra_horizon_weeks):
        ws = week_start_from_index(w, week0)
        diffs = tet_weeks - w
        wtt = int(diffs[int(np.argmin(np.abs(diffs)))])
        days = [ws + timedelta(days=k) for k in range(7)]
        is_hol = int(any((d.month, d.day) in HOLIDAYS for d in days))
        mid = ws + timedelta(days=3)
        rows.append(
            dict(
                week_index=w,
                week_start=ws.isoformat(),
                week_of_year=int(mid.isocalendar().week),
                month=int(mid.month),
                weeks_to_tet=int(np.clip(wtt, -10, 10)),
                is_tet_week=int(wtt == 0),
                is_pre_tet=int(1 <= wtt <= 4),
                is_holiday_week=is_hol,
                is_history_week=bool(w < n_weeks),
            )
        )
    return pd.DataFrame(rows)


def _ar1(rng: np.random.Generator, length: int, phi: float, sd: float) -> np.ndarray:
    z = np.zeros(length, dtype=float)
    eps = rng.normal(0.0, sd, length)
    for t in range(1, length):
        z[t] = phi * z[t - 1] + eps[t]
    return z


def compute_commitments_as_of(
    tx_df: pd.DataFrame,
    origins: list[int],
    week0: date,
    horizons: tuple[int, ...] = V21_HORIZONS,
) -> pd.DataFrame:
    """Tính bảng cam kết (commitments) tại các mốc T cho cả hai phạm vi VENDOR và MARKET.

    Chống rò rỉ nghiêm ngặt:
    - Chỉ tính dòng có created_week < T
    - target_week == T + (h - 1)
    - Chưa bị hủy trước T (cancelled_week là NA hoặc cancelled_week >= T)
    - Không phụ thuộc delivered_at, không phụ thuộc giao dịch/hủy sau T!
    """
    if tx_df.empty:
        return pd.DataFrame(
            columns=[
                "scope", "origin_week", "origin_week_start", "horizon_h", "target_week", "target_week_start",
                "vendor_id", "catalog_item_code", "region_code",
                "committed_qty_kg", "committed_demo_qty_kg", "committed_sim_qty_kg",
                "committed_order_count", "contributing_vendor_count",
            ]
        )

    out_rows: list[dict[str, Any]] = []
    for origin in origins:
        origin_ws = week_start_from_index(origin, week0).isoformat()
        known_mask = (tx_df["created_week"] < origin) & (
            tx_df["cancelled_week"].isna() | (tx_df["cancelled_week"] >= origin)
        )
        known = tx_df[known_mask]
        for h in horizons:
            t_wk = origin + (h - 1)
            t_ws = week_start_from_index(t_wk, week0).isoformat()
            sub = known[known["target_week"] == t_wk]
            if sub.empty:
                continue

            # VENDOR scope
            v_grp = sub.groupby(["vendor_id", "catalog_item_code", "region_code"], sort=True)
            for (vid, code, reg), g in v_grp:
                demo_q = float(g.loc[g["source_type"] == "DEMO_TRANSACTION", "qty_kg"].sum())
                sim_q = float(g.loc[g["source_type"] == "SIMULATED", "qty_kg"].sum())
                out_rows.append(
                    dict(
                        scope="VENDOR",
                        origin_week=int(origin),
                        origin_week_start=origin_ws,
                        horizon_h=int(h),
                        target_week=int(t_wk),
                        target_week_start=t_ws,
                        vendor_id=str(vid),
                        catalog_item_code=str(code),
                        region_code=str(reg),
                        committed_qty_kg=round(demo_q + sim_q, 3),
                        committed_demo_qty_kg=round(demo_q, 3),
                        committed_sim_qty_kg=round(sim_q, 3),
                        committed_order_count=int(g["parent_order_id"].nunique()),
                        contributing_vendor_count=1,
                    )
                )

            # MARKET scope (aggregated from the exact same filtered known lines)
            m_grp = sub.groupby(["catalog_item_code", "region_code"], sort=True)
            for (code, reg), g in m_grp:
                demo_q = float(g.loc[g["source_type"] == "DEMO_TRANSACTION", "qty_kg"].sum())
                sim_q = float(g.loc[g["source_type"] == "SIMULATED", "qty_kg"].sum())
                out_rows.append(
                    dict(
                        scope="MARKET",
                        origin_week=int(origin),
                        origin_week_start=origin_ws,
                        horizon_h=int(h),
                        target_week=int(t_wk),
                        target_week_start=t_ws,
                        vendor_id="MARKET_ALL",
                        catalog_item_code=str(code),
                        region_code=str(reg),
                        committed_qty_kg=round(demo_q + sim_q, 3),
                        committed_demo_qty_kg=round(demo_q, 3),
                        committed_sim_qty_kg=round(sim_q, 3),
                        committed_order_count=int(g["parent_order_id"].nunique()),
                        contributing_vendor_count=int(g["vendor_id"].nunique()),
                    )
                )

    df = pd.DataFrame(out_rows)
    if not df.empty:
        df = df.sort_values(
            ["scope", "origin_week", "horizon_h", "catalog_item_code", "region_code", "vendor_id"]
        ).reset_index(drop=True)
    return df


def lookup_external_price_as_of(
    ext_refs: list[dict[str, Any]],
    code: str,
    region: str,
    week_idx: int,
    week0: date,
) -> tuple[int | None, str, bool]:
    """Tra cứu giá tham chiếu bên ngoài biết được tại tuần week_idx (chống rò rỉ tương lai).

    Trả về: (price_vnd, provenance, is_direct_independent_obs)
    - DIRECT_OBSERVATION: quan sát trực tiếp đúng mã, đúng vùng, đúng tuần công bố/quan sát (chỉ đếm 1 lần)
    - CARRIED_FORWARD: kéo dài từ quan sát trước cùng mã & cùng vùng (KHÔNG đếm là quan sát độc lập)
    - CROSS_REGION_PROXY: chuyển vùng từ quan sát đã công bố cùng mã ở vùng khác (KHÔNG đếm là quan sát độc lập)
    - NONE: chưa có giá tham chiếu ngoài biết tại tuần này
    """
    same_reg = []
    other_reg = []
    for r in ext_refs:
        if r["catalogItemCode"] != code:
            continue
        known_d = parse_vn_date(r.get("publishedDate") or r["observedDate"])
        obs_d = parse_vn_date(r["observedDate"])
        if known_d is None or obs_d is None:
            continue
        known_w = week_index_from_vn_date(known_d, week0)
        obs_w = week_index_from_vn_date(obs_d, week0)
        if known_w > week_idx:
            continue  # Strictly invisible before publication week!
        entry = (known_w, obs_w, int(r["priceVnd"]))
        if r.get("regionCode") == region:
            same_reg.append(entry)
        else:
            other_reg.append(entry)

    if same_reg:
        same_reg.sort(key=lambda x: (x[0], x[1]))
        known_w, obs_w, price = same_reg[-1]
        if known_w == week_idx:
            return price, "DIRECT_OBSERVATION", True
        return price, "CARRIED_FORWARD", False
    if other_reg:
        other_reg.sort(key=lambda x: (x[0], x[1]))
        _, _, price = other_reg[-1]
        return price, "CROSS_REGION_PROXY", False
    return None, "NONE", False


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def generate_v21_dataset(
    export_dir: Path,
    out_dir: Path,
    origin_t_date: str = "2026-12-21",
    seed: int = 20261221,
) -> dict[str, Any]:
    """Sinh đầy đủ tập dữ liệu thực nghiệm V2.1 cho AI-01 (MARKET + VENDOR + Commitments + Quarantine)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)

    origin_dt = vn_monday(parse_vn_date(origin_t_date))
    week0 = origin_dt - timedelta(weeks=V21_N_WEEKS)
    origin_week_idx = V21_N_WEEKS  # T = 156; history = 0..155; forward horizons h=1..4 -> 156..159

    mapping = json.loads((export_dir / "mapping_61.json").read_text(encoding="utf-8"))
    vendors_raw = json.loads((export_dir / "vendors.json").read_text(encoding="utf-8"))
    service_areas_raw = json.loads((export_dir / "vendor_service_areas.json").read_text(encoding="utf-8"))
    products_raw = json.loads((export_dir / "products.json").read_text(encoding="utf-8"))
    inv_raw = json.loads((export_dir / "inventory_snapshot.json").read_text(encoding="utf-8"))
    order_lines_raw = json.loads((export_dir / "demo_order_lines.json").read_text(encoding="utf-8"))
    order_events_raw = json.loads((export_dir / "order_events.json").read_text(encoding="utf-8"))
    refs_raw = json.loads((export_dir / "price_references.json").read_text(encoding="utf-8"))
    export_meta = (
        json.loads((export_dir / "export_metadata.json").read_text(encoding="utf-8"))
        if (export_dir / "export_metadata.json").exists()
        else {}
    )

    cal = build_v21_calendar(week0, V21_N_WEEKS, extra_horizon_weeks=4)
    woy = cal["week_of_year"].to_numpy()
    wtt = cal["weeks_to_tet"].to_numpy()
    hol = cal["is_holiday_week"].to_numpy()
    t_arr = np.arange(len(cal))

    # 1. Dimension tables (strictly item-level eligibility for 54 KG + 7 non-KG)
    ext_refs = [r for r in refs_raw if r.get("sourceType") == "EXTERNAL_REFERENCE"]
    ext_items_set = {r["catalogItemCode"] for r in ext_refs}

    dim_items_rows = []
    for it in sorted(mapping["items"], key=lambda x: x["catalogItemCode"]):
        eligible = bool(it.get("forecastEligible") and it.get("saleUnit") == "KG")
        dim_items_rows.append(
            dict(
                catalog_item_code=it["catalogItemCode"],
                product_name=it["productName"],
                category_slug=it["categorySlug"],
                commodity_code=it["commodityCode"],
                commodity_name=it["commodityName"],
                variety_code=it.get("varietyCode") or "",
                variety_name=it.get("varietyName") or "",
                processing_form=it.get("processingForm") or "",
                sale_unit=it["saleUnit"],
                pack_weight_kg=it.get("packWeightKg"),
                default_grade_code=it.get("defaultGradeCode") or "GRADE_1",
                forecast_eligible=eligible,
                exclude_reason="" if eligible else (it.get("excludeReason") or "Đơn vị ngoài kg"),
                has_external_price_ref=it["catalogItemCode"] in ext_items_set,
            )
        )
    dim_items = pd.DataFrame(dim_items_rows)
    kg_items = dim_items[dim_items["forecast_eligible"]].reset_index(drop=True)
    kg_codes = set(kg_items["catalog_item_code"])
    all_item_codes = set(dim_items["catalog_item_code"])

    dim_vendors = pd.DataFrame(vendors_raw).sort_values("vendor_id").reset_index(drop=True)
    dim_products = pd.DataFrame(products_raw).sort_values("product_id").reset_index(drop=True)
    dim_service_areas = pd.DataFrame(service_areas_raw).sort_values(["vendor_id", "region_code"]).reset_index(drop=True)
    fact_price_refs = pd.DataFrame(refs_raw)
    fact_inv_snap = pd.DataFrame(inv_raw).sort_values("product_id").reset_index(drop=True)
    fact_inv_snap["snapshot_origin_week"] = origin_week_idx
    fact_inv_snap["snapshot_origin_date"] = origin_dt.isoformat()

    # Active public KG combinations: vendor x catalog_item_code x valid active service region (benchmark: 513)
    pub_kg_products = dim_products[
        (dim_products["is_public"] == True)  # noqa: E712
        & (dim_products["sale_unit"] == "KG")
        & (dim_products["catalog_item_code"].isin(kg_codes))
    ].copy()

    active_vendor_items = (
        pub_kg_products.groupby(["vendor_id", "catalog_item_code"], sort=True)
        .agg(
            sku_count=("sku", "nunique"),
            sku_list=("sku", lambda s: "|".join(sorted(s.unique()))),
            base_price_vnd=("unit_price_vnd", "median"),
            base_moq=("moq", "median"),
            any_preorder=("preorder_enabled", "any"),
        )
        .reset_index()
    )
    active_vendor_combos = active_vendor_items.merge(
        dim_service_areas[["vendor_id", "region_code", "min_lead_time_days"]],
        on="vendor_id",
        how="inner",
    ).sort_values(["vendor_id", "catalog_item_code", "region_code"]).reset_index(drop=True)

    # Index products per (vendor_id, catalog_item_code)
    prods_by_vi: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for row in pub_kg_products.to_dict(orient="records"):
        prods_by_vi.setdefault((row["vendor_id"], row["catalog_item_code"]), []).append(row)

    # 2. Index cancellation / expiry timestamps from order_status_history (per vendorOrder first, fallback parentOrder)
    cancel_statuses = {"CANCELLED", "PAYMENT_EXPIRED", "CONFIRMATION_EXPIRED"}
    vo_cancel_dt: dict[str, date] = {}
    po_cancel_dt: dict[str, date] = {}
    for ev in order_events_raw:
        if ev.get("new_status") not in cancel_statuses:
            continue
        ev_d = parse_vn_date(ev.get("event_created_at_utc") or ev.get("event_date_vn"))
        if ev_d is None:
            continue
        vid_o = ev.get("vendor_order_id")
        pid_o = ev.get("parent_order_id")
        if vid_o:
            if vid_o not in vo_cancel_dt or ev_d < vo_cancel_dt[vid_o]:
                vo_cancel_dt[vid_o] = ev_d
        elif pid_o:
            if pid_o not in po_cancel_dt or ev_d < po_cancel_dt[pid_o]:
                po_cancel_dt[pid_o] = ev_d

    # 3. Parse & strictly classify ALL live DB order lines (NO silent CENTRAL default, NO delivered_at leakage, NO post-origin leakage!)
    demo_tx_rows: list[dict[str, Any]] = []
    post_origin_demo_rows: list[dict[str, Any]] = []
    quarantine_rows: list[dict[str, Any]] = []
    non_kg_order_rows: list[dict[str, Any]] = []

    for o in order_lines_raw:
        oid = o["order_item_id"]
        vid = o["vendor_id"]
        owner_vid = o["product_owner_vendor_id"]
        code = o.get("catalog_item_code")
        unit = o.get("sale_unit")
        qty = float(o["quantity"])
        region = o.get("region_code") or "UNMAPPED"

        # Ownership / linkage check
        if vid != owner_vid or not code or code not in all_item_codes:
            quarantine_rows.append(
                dict(
                    quarantine_reason="OWNERSHIP_OR_LINKAGE_MISMATCH",
                    order_item_id=oid,
                    vendor_order_id=o["vendor_order_id"],
                    parent_order_id=o["parent_order_id"],
                    order_number=o["order_number"],
                    vendor_id=vid,
                    product_id=o["product_id"],
                    sku=o["sku"],
                    catalog_item_code=code or "",
                    sale_unit=unit or "",
                    raw_province=o.get("raw_province") or "",
                    quantity=round(qty, 3),
                )
            )
            continue

        # Separate non-KG items explicitly
        if unit != "KG" or code not in kg_codes:
            non_kg_order_rows.append(
                dict(
                    order_item_id=oid,
                    parent_order_id=o["parent_order_id"],
                    order_number=o["order_number"],
                    catalog_item_code=code,
                    sale_unit=unit,
                    region_code=region,
                    quantity=round(qty, 3),
                )
            )
            continue

        # Quarantine UNMAPPED delivery regions (NEVER default to CENTRAL!)
        if region not in V21_REGIONS:
            quarantine_rows.append(
                dict(
                    quarantine_reason="UNMAPPED_REGION",
                    order_item_id=oid,
                    vendor_order_id=o["vendor_order_id"],
                    parent_order_id=o["parent_order_id"],
                    order_number=o["order_number"],
                    vendor_id=vid,
                    product_id=o["product_id"],
                    sku=o["sku"],
                    catalog_item_code=code,
                    sale_unit=unit,
                    raw_province=o.get("raw_province") or "",
                    quantity=round(qty, 3),
                )
            )
            continue

        # Normalize creation timestamp strictly to Asia/Ho_Chi_Minh!
        created_d_vn = parse_vn_date(o["order_created_at_utc"])
        created_w = week_index_from_vn_date(created_d_vn, week0)

        # Target week strictly from information known at order creation (NEVER delivered_at!)
        checkout_type = o.get("checkout_type") or "IN_STOCK"
        # Vendor confirmation and current product lead time can change after
        # checkout. Only the immutable value captured on the order is usable.
        target_d_vn, target_week_source = target_date_at_checkout(o, created_d_vn)

        target_w = week_index_from_vn_date(target_d_vn, week0)
        if target_w < 0:
            quarantine_rows.append(dict(
                quarantine_reason="OUTSIDE_HISTORY_WINDOW", order_item_id=oid,
                vendor_order_id=o["vendor_order_id"], parent_order_id=o["parent_order_id"],
                order_number=o["order_number"], vendor_id=vid, product_id=o["product_id"],
                sku=o["sku"], catalog_item_code=code, sale_unit=unit,
                raw_province=o.get("raw_province") or "", quantity=round(qty, 3),
            ))
            continue

        # Cancellation evidence (from status history or final cancelled status)
        is_cancelled_final = (
            o.get("vendor_order_status") == "CANCELLED"
            or o.get("parent_status") in cancel_statuses
        )
        cancel_d = vo_cancel_dt.get(o["vendor_order_id"]) or po_cancel_dt.get(o["parent_order_id"])
        if cancel_d is not None:
            cancelled_w: int | None = week_index_from_vn_date(cancel_d, week0)
            cancel_source = "ORDER_STATUS_HISTORY"
        elif is_cancelled_final:
            cancelled_w = created_w
            cancel_source = "STATUS_FALLBACK_NO_EVENT"
        else:
            cancelled_w = None
            cancel_source = "NOT_CANCELLED"

        # Delivery evidence (ONLY when delivered_at IS NOT NULL or status in DELIVERED/COMPLETED!)
        has_delivery_evidence = bool(
            o.get("delivered_at_utc") is not None
            or o.get("vendor_order_status") in ("DELIVERED", "COMPLETED")
        )
        delivered_qty = round(qty, 3) if (has_delivery_evidence and not is_cancelled_final) else 0.0
        cancelled_qty = round(qty, 3) if is_cancelled_final else 0.0
        open_pending_qty = round(qty, 3) if (not has_delivery_evidence and not is_cancelled_final) else 0.0

        row_obj = dict(
            transaction_id=oid,
            vendor_order_id=o["vendor_order_id"],
            parent_order_id=o["parent_order_id"],
            order_number=o["order_number"],
            vendor_id=vid,
            product_id=o["product_id"],
            sku=o["sku"],
            catalog_item_code=code,
            region_code=region,
            order_type=checkout_type,
            created_date_vn=created_d_vn.isoformat(),
            created_week=int(created_w),
            target_week=int(target_w),
            target_week_start=week_start_from_index(target_w, week0).isoformat(),
            target_week_source=target_week_source,
            cancelled_week=cancelled_w,
            cancel_source=cancel_source,
            status="CANCELLED" if is_cancelled_final else "ACTIVE",
            qty_kg=round(qty, 3),
            delivered_qty_kg=delivered_qty,
            cancelled_qty_kg=cancelled_qty,
            open_pending_qty_kg=open_pending_qty,
            unmet_qty_kg=0.0,
            has_delivery_evidence=has_delivery_evidence,
            moq_kg=round(float(o.get("moq_snapshot") or 1.0), 3),
            unit_price_vnd=int(o["unit_price_vnd"]),
            line_value_vnd=int(round(qty * int(o["unit_price_vnd"]))),
            source_type="DEMO_TRANSACTION",
            in_history_window=bool(target_w < origin_week_idx),
        )
        if created_w >= origin_week_idx:
            # Order created ON or AFTER forecast origin T (partial current week) -> exclude from pre-T history/commitments to prevent leakage, log & reconcile separately!
            post_origin_demo_rows.append(row_obj)
        else:
            demo_tx_rows.append(row_obj)

    # Track occupied (vendor_id, catalog_item_code, region_code, target_week) cells from DEMO_TRANSACTION
    # to guarantee ZERO double-counting when merging simulated history!
    demo_occupied_cells: set[tuple[str, str, str, int]] = {
        (r["vendor_id"], r["catalog_item_code"], r["region_code"], r["target_week"])
        for r in demo_tx_rows
    }

    # Track earliest demo week per (vendor_id, catalog_item_code, region_code) combo
    earliest_demo_week_by_combo: dict[tuple[str, str, str], int] = {}
    for r in demo_tx_rows:
        ckey = (r["vendor_id"], r["catalog_item_code"], r["region_code"])
        w_min = max(0, min(r["created_week"], r["target_week"]))
        if ckey not in earliest_demo_week_by_combo or w_min < earliest_demo_week_by_combo[ckey]:
            earliest_demo_week_by_combo[ckey] = w_min

    # 4. Deterministic vendor behavioral profiles (established, mid-period, cold-start/low-history)
    # Documented simulation assumption: pre-demo simulated history models realistic multi-year onboarding
    # before the demo DB creation timestamp, while preserving all real DEMO_TRANSACTION cells untouched.
    vendor_ids_sorted = dim_vendors["vendor_id"].tolist()
    bt_mult = {"ENTERPRISE": 1.35, "COOPERATIVE": 1.15, "HOUSEHOLD_BUSINESS": 0.85, "INDIVIDUAL_PRODUCER": 0.7}
    vendor_bt = dict(zip(dim_vendors["vendor_id"], dim_vendors["business_type"]))
    vendor_home_reg = dict(zip(dim_vendors["vendor_id"], dim_vendors["primary_region_code"]))

    vendor_profiles: dict[str, dict[str, Any]] = {}
    for idx, vid in enumerate(vendor_ids_sorted):
        if idx < 18:
            sim_open = 0
            cohort = "ESTABLISHED"
        elif idx < 22:
            sim_open = int(60 + (idx - 18) * 14)
            cohort = "MID_PERIOD"
        elif idx < 24:
            sim_open = int(146 + (idx - 22) * 3)
            cohort = "LOW_HISTORY"
        else:
            sim_open = 154
            cohort = "COLD_START"

        scale = float(np.exp(rng.normal(0.0, 0.32)) * bt_mult.get(vendor_bt.get(vid, "ENTERPRISE"), 1.0))
        growth = float(rng.normal(0.08, 0.09))
        preorder_share = float(np.clip(rng.uniform(0.18, 0.36), 0.12, 0.45))
        recurring_share = float(np.clip(rng.uniform(0.15, 0.30), 0.10, 0.35))
        cancel_rate = float(np.clip(rng.uniform(0.04, 0.09), 0.02, 0.12))

        vendor_profiles[vid] = dict(
            vendor_id=vid,
            cohort=cohort,
            sim_open_week=sim_open,
            scale=round(scale, 4),
            growth=round(growth, 4),
            preorder_share=round(preorder_share, 4),
            recurring_share=round(recurring_share, 4),
            cancel_rate=round(cancel_rate, 4),
            home_region=vendor_home_reg.get(vid, "CENTRAL"),
        )

    # 5. Simulate realistic VENDOR-level transactions across weeks 0..159 (including forward preorders for T..T+3!)
    item_cat_map = dict(zip(kg_items["catalog_item_code"], kg_items["category_slug"]))
    item_cmd_map = dict(zip(kg_items["catalog_item_code"], kg_items["commodity_code"]))

    sim_tx_rows: list[dict[str, Any]] = []
    # Track simulated stockout unmet demand per (vendor_id, catalog_item_code, region_code, week)
    sim_unmet_map: dict[tuple[str, str, str, int], float] = {}
    combo_open_week: dict[tuple[str, str, str], int] = {}
    sim_seq = 1

    # Also compute item-level median price across DB for price elasticity baseline
    item_median_price = (
        pub_kg_products.groupby("catalog_item_code")["unit_price_vnd"].median().to_dict()
    )

    for combo in active_vendor_combos.itertuples(index=False):
        vid = combo.vendor_id
        code = combo.catalog_item_code
        reg = combo.region_code
        vp = vendor_profiles[vid]
        cat = item_cat_map[code]
        pf = CATEGORY_PROFILES.get(cat, CATEGORY_PROFILES["vegetables"])
        prods = prods_by_vi[(vid, code)]
        base_price = float(combo.base_price_vnd)
        base_moq = max(1.0, float(combo.base_moq))

        # Respect any existing demo order in this exact (vendor, item, region) combo!
        open_w = vp["sim_open_week"]
        if reg != vp["home_region"] and vp["cohort"] == "ESTABLISHED" and rng.random() < 0.12:
            open_w = int(rng.integers(15, 70))
        if (vid, code, reg) in earliest_demo_week_by_combo:
            open_w = min(open_w, earliest_demo_week_by_combo[(vid, code, reg)])
        combo_open_week[(vid, code, reg)] = open_w

        # Category seasonality + Tet + holiday + price dynamics across 160 weeks (0..159)
        n_total_w = len(cal)
        season_dem = np.exp(pf["demand_amp"] * np.cos(2 * np.pi * (woy - pf["demand_peak"]) / 52.18))
        season_price = np.exp(-pf["price_amp"] * np.cos(2 * np.pi * (woy - pf["supply_peak"]) / 52.18))
        u = pf["tet_uplift"]
        tet_shape = {4: 1 + 0.3 * u, 3: 1 + 0.6 * u, 2: 1 + 1.0 * u, 1: 1 + 0.8 * u, 0: 0.45, -1: 0.75}
        tet_mult = np.array([tet_shape.get(int(x), 1.0) for x in wtt], dtype=float)
        hol_mult = np.where(hol == 1, 0.88, 1.0)
        trend_mult = np.exp(vp["growth"] * (t_arr - (V21_N_WEEKS - 1)) / 52.0)
        infl = np.exp(0.03 * (t_arr - (V21_N_WEEKS - 1)) / 52.0)
        dem_noise = np.exp(_ar1(rng, n_total_w, 0.60, 0.22))
        price_noise = np.exp(_ar1(rng, n_total_w, 0.72, 0.04))

        home_mult = 1.15 if reg == vp["home_region"] else 0.72
        base_rate = 1.05 * vp["scale"] * V21_REGION_MARKET_MULT[reg] * home_mult

        for target_w in range(open_w, n_total_w):
            # ZERO DOUBLE-COUNTING: skip simulation if real DEMO_TRANSACTION exists in this (vendor, item, region, week)!
            if (vid, code, reg, target_w) in demo_occupied_cells:
                continue

            is_future_horizon = target_w >= origin_week_idx
            sim_price = int(
                max(
                    1000,
                    round(
                        (base_price * V21_REGION_PRICE_MULT[reg] * season_price[target_w] * infl[target_w] * price_noise[target_w])
                        / 100.0
                    )
                    * 100,
                )
            )
            price_ratio = sim_price / max(1.0, float(item_median_price.get(code, base_price)))
            price_eff = float(np.clip(price_ratio ** pf["elasticity"], 0.55, 1.65))
            lam = base_rate * season_dem[target_w] * tet_mult[target_w] * hol_mult[target_w] * trend_mult[target_w] * price_eff * dem_noise[target_w]

            n_ord = int(rng.poisson(max(0.02, lam)))
            if n_ord == 0:
                continue

            # For target_w >= origin_week_idx (T..T+3), ONLY emit advance preorders/recurring orders created BEFORE T!
            # (Real spot orders in future weeks haven't happened yet at T -> zero future leakage!)
            accepted_lines = []
            for _k in range(n_ord):
                r_type = rng.random()
                if r_type < vp["preorder_share"]:
                    otype = "PREORDER"
                    lead_w = int(rng.choice([1, 2, 3, 4], p=[0.40, 0.30, 0.20, 0.10]))
                    tw_src = "PREORDER_LEAD_WEEKS"
                elif r_type < vp["preorder_share"] + vp["recurring_share"]:
                    otype = "RECURRING"
                    lead_w = int(rng.choice([1, 2], p=[0.65, 0.35]))
                    tw_src = "RECURRING_SCHEDULE"
                else:
                    otype = "IN_STOCK"
                    lead_w = 0
                    tw_src = "CREATED_WEEK_FALLBACK"

                created_w = target_w - lead_w
                if created_w < open_w:
                    continue
                if created_w >= origin_week_idx:
                    # Strictly never generate orders created at or after T!
                    continue
                if is_future_horizon and lead_w == 0:
                    continue

                prod = prods[int(rng.integers(0, len(prods)))]
                p_moq = max(1.0, float(prod["moq"]))
                mult = 1.0 if rng.random() < 0.20 else float(1.25 + rng.exponential(1.25))
                q_line = float(max(p_moq, round(p_moq * mult)))

                # Realistic cancellations (including cancellations BEFORE T and cancellations AFTER T on advance orders)
                is_can = rng.random() < vp["cancel_rate"]
                if is_can:
                    if created_w < target_w:
                        # Cancel somewhere in [created_w, min(target_w, origin_week_idx - 1)]
                        # For forward-horizon orders (target_w >= T), only cancel before T if known before T
                        hi = min(target_w, origin_week_idx - 1)
                        c_wk: int | None = int(rng.integers(created_w, hi + 1)) if hi >= created_w else created_w
                    else:
                        c_wk = created_w
                else:
                    c_wk = None

                accepted_lines.append((prod, p_moq, q_line, otype, created_w, tw_src, c_wk))

            if not accepted_lines:
                continue

            # Realistic stockout unmet demand (~5.5% of active historical weeks)
            if not is_future_horizon and rng.random() < 0.055:
                active_req = sum(x[2] for x in accepted_lines if x[6] is None)
                if active_req > 0:
                    unmet_ratio = float(rng.uniform(0.15, 0.45))
                    unmet_total = round(active_req * unmet_ratio, 3)
                    sim_unmet_map[(vid, code, reg, target_w)] = unmet_total
                else:
                    unmet_total = 0.0
            else:
                unmet_total = 0.0

            active_count = sum(1 for x in accepted_lines if x[6] is None)
            per_active_unmet = round(unmet_total / active_count, 3) if (unmet_total > 0 and active_count > 0) else 0.0

            for prod, p_moq, q_line, otype, created_w, tw_src, c_wk in accepted_lines:
                is_cancelled = c_wk is not None
                # Historical non-cancelled orders in weeks < T-1 are delivered; very recent week T-1 may still be in-transit (~12%)
                if is_cancelled:
                    deliv_q = 0.0
                    canc_q = round(q_line, 3)
                    open_q = 0.0
                    unmet_q = 0.0
                    has_deliv = False
                elif is_future_horizon:
                    deliv_q = 0.0
                    canc_q = 0.0
                    open_q = round(q_line, 3)
                    unmet_q = 0.0
                    has_deliv = False
                else:
                    unmet_q = min(round(q_line, 3), per_active_unmet)
                    fulfilled_q = round(max(0.0, q_line - unmet_q), 3)
                    in_transit = (target_w == origin_week_idx - 1) and (rng.random() < 0.12)
                    if in_transit:
                        deliv_q = 0.0
                        open_q = fulfilled_q
                        has_deliv = False
                    else:
                        deliv_q = fulfilled_q
                        open_q = 0.0
                        has_deliv = fulfilled_q > 0
                    canc_q = 0.0

                created_d_str = week_start_from_index(created_w, week0).isoformat()
                sim_tx_rows.append(
                    dict(
                        transaction_id=f"SIM-V21-{sim_seq:07d}",
                        vendor_order_id=f"SIM-VO-{target_w:03d}-{sim_seq:07d}",
                        parent_order_id=f"SIM-PO-{target_w:03d}-{sim_seq:07d}",
                        order_number=f"SIM-PO-{target_w:03d}-{sim_seq:07d}",
                        vendor_id=vid,
                        product_id=prod["product_id"],
                        sku=prod["sku"],
                        catalog_item_code=code,
                        region_code=reg,
                        order_type=otype,
                        created_date_vn=created_d_str,
                        created_week=int(created_w),
                        target_week=int(target_w),
                        target_week_start=week_start_from_index(target_w, week0).isoformat(),
                        target_week_source=tw_src,
                        cancelled_week=c_wk,
                        cancel_source="SIMULATED_CANCEL_EVENT" if is_cancelled else "NOT_CANCELLED",
                        status="CANCELLED" if is_cancelled else "ACTIVE",
                        qty_kg=round(q_line, 3),
                        delivered_qty_kg=deliv_q,
                        cancelled_qty_kg=canc_q,
                        open_pending_qty_kg=open_q,
                        unmet_qty_kg=unmet_q,
                        has_delivery_evidence=has_deliv,
                        moq_kg=round(p_moq, 3),
                        unit_price_vnd=sim_price,
                        line_value_vnd=int(round(q_line * sim_price)),
                        source_type="SIMULATED",
                        in_history_window=bool(target_w < origin_week_idx),
                    )
                )
                sim_seq += 1

    # 6. Combine ONE deduplicated transaction table (stable sort)
    fact_tx = pd.DataFrame(demo_tx_rows + sim_tx_rows)
    fact_tx["cancelled_week"] = fact_tx["cancelled_week"].astype("Int64")
    fact_tx = fact_tx.sort_values(
        ["target_week", "created_week", "source_type", "vendor_id", "catalog_item_code", "region_code", "transaction_id"]
    ).reset_index(drop=True)

    # Separate historical transactions (target_week in 0..155) for weekly history tables (fully vectorized!)
    hist_tx = fact_tx[fact_tx["target_week"] < origin_week_idx].copy()
    is_active = hist_tx["status"] == "ACTIVE"
    is_demo = hist_tx["source_type"] == "DEMO_TRANSACTION"
    is_sim = hist_tx["source_type"] == "SIMULATED"
    hist_tx["_ord_active"] = np.where(is_active, hist_tx["qty_kg"], 0.0)
    hist_tx["_ord_demo"] = np.where(is_active & is_demo, hist_tx["qty_kg"], 0.0)
    hist_tx["_ord_sim"] = np.where(is_active & is_sim, hist_tx["qty_kg"], 0.0)
    hist_tx["_val_active"] = np.where(is_active, hist_tx["line_value_vnd"], 0.0)
    hist_tx["_demo_po"] = hist_tx["parent_order_id"].where(is_demo)
    hist_tx["_sim_po"] = hist_tx["parent_order_id"].where(is_sim)
    hist_active = hist_tx[is_active].copy()

    agg_v_all = (
        hist_tx.groupby(["vendor_id", "catalog_item_code", "region_code", "target_week"], sort=True)
        .agg(
            demo_order_count=("_demo_po", "nunique"),
            sim_order_count=("_sim_po", "nunique"),
            total_order_count=("parent_order_id", "nunique"),
            ordered_qty_kg=("_ord_active", "sum"),
            demo_ordered_qty_kg=("_ord_demo", "sum"),
            sim_ordered_qty_kg=("_ord_sim", "sum"),
            delivered_qty_kg=("delivered_qty_kg", "sum"),
            cancelled_qty_kg=("cancelled_qty_kg", "sum"),
            open_pending_qty_kg=("open_pending_qty_kg", "sum"),
            unmet_qty_kg=("unmet_qty_kg", "sum"),
            total_value_vnd=("_val_active", "sum"),
        )
    )
    agg_v_dict = agg_v_all.to_dict(orient="index")

    # 7. Build VENDOR weekly panel (all 513 active vendor x item x region combos x 156 weeks, plus any inactive vendor combos with demo history!)
    all_vendor_combos_set = set(
        zip(active_vendor_combos["vendor_id"], active_vendor_combos["catalog_item_code"], active_vendor_combos["region_code"])
    )
    for r in demo_tx_rows:
        all_vendor_combos_set.add((r["vendor_id"], r["catalog_item_code"], r["region_code"]))
    active_vendor_combos_set = set(
        zip(active_vendor_combos["vendor_id"], active_vendor_combos["catalog_item_code"], active_vendor_combos["region_code"])
    )

    vendor_weekly_rows: list[dict[str, Any]] = []
    for vid, code, reg in sorted(all_vendor_combos_set):
        is_active_combo = (vid, code, reg) in active_vendor_combos_set
        open_w = combo_open_week.get((vid, code, reg), 0)
        cat = item_cat_map[code]
        cmd = item_cmd_map[code]
        for w in range(V21_N_WEEKS):
            ws = cal.at[w, "week_start"]
            cell = agg_v_dict.get((vid, code, reg, w))
            if w < open_w and cell is None:
                vendor_weekly_rows.append(
                    dict(
                        scope="VENDOR",
                        week_index=w,
                        week_start=ws,
                        vendor_id=vid,
                        catalog_item_code=code,
                        commodity_code=cmd,
                        category_slug=cat,
                        region_code=reg,
                        sale_unit="KG",
                        is_active_listing_combo=is_active_combo,
                        activity_state="NOT_YET_OPEN",
                        demo_order_count=0,
                        sim_order_count=0,
                        total_order_count=0,
                        ordered_qty_kg=np.nan,
                        demo_ordered_qty_kg=0.0,
                        sim_ordered_qty_kg=0.0,
                        delivered_qty_kg=np.nan,
                        cancelled_qty_kg=0.0,
                        open_pending_qty_kg=0.0,
                        unmet_qty_kg=0.0,
                        stockout_flag=False,
                        zero_order_flag=False,
                        avg_unit_price_vnd=np.nan,
                        demand_source_type="NOT_YET_OPEN",
                    )
                )
                continue

            if cell is None:
                vendor_weekly_rows.append(
                    dict(
                        scope="VENDOR",
                        week_index=w,
                        week_start=ws,
                        vendor_id=vid,
                        catalog_item_code=code,
                        commodity_code=cmd,
                        category_slug=cat,
                        region_code=reg,
                        sale_unit="KG",
                        is_active_listing_combo=is_active_combo,
                        activity_state="ACTIVE_ZERO_ORDER",
                        demo_order_count=0,
                        sim_order_count=0,
                        total_order_count=0,
                        ordered_qty_kg=0.0,
                        demo_ordered_qty_kg=0.0,
                        sim_ordered_qty_kg=0.0,
                        delivered_qty_kg=0.0,
                        cancelled_qty_kg=0.0,
                        open_pending_qty_kg=0.0,
                        unmet_qty_kg=0.0,
                        stockout_flag=False,
                        zero_order_flag=True,
                        avg_unit_price_vnd=np.nan,
                        demand_source_type="SIMULATED",
                    )
                )
                continue

            ord_q = round(float(cell["ordered_qty_kg"]), 3)
            demo_q = round(float(cell["demo_ordered_qty_kg"]), 3)
            sim_q = round(float(cell["sim_ordered_qty_kg"]), 3)
            deliv_q = round(float(cell["delivered_qty_kg"]), 3)
            canc_q = round(float(cell["cancelled_qty_kg"]), 3)
            open_q = round(float(cell["open_pending_qty_kg"]), 3)
            unmet_q = round(float(cell["unmet_qty_kg"]), 3)
            avg_p = round(float(cell["total_value_vnd"]) / ord_q, 2) if ord_q > 0 else np.nan
            d_src = "DEMO_TRANSACTION" if cell["demo_order_count"] > 0 else "SIMULATED"
            act_state = (
                "STOCKOUT"
                if unmet_q > 0
                else ("ACTIVE_WITH_ORDERS" if ord_q > 0 else "ACTIVE_ZERO_ORDER")
            )
            vendor_weekly_rows.append(
                dict(
                    scope="VENDOR",
                    week_index=w,
                    week_start=ws,
                    vendor_id=vid,
                    catalog_item_code=code,
                    commodity_code=cmd,
                    category_slug=cat,
                    region_code=reg,
                    sale_unit="KG",
                    is_active_listing_combo=is_active_combo,
                    activity_state=act_state,
                    demo_order_count=int(cell["demo_order_count"]),
                    sim_order_count=int(cell["sim_order_count"]),
                    total_order_count=int(cell["total_order_count"]),
                    ordered_qty_kg=ord_q,
                    demo_ordered_qty_kg=demo_q,
                    sim_ordered_qty_kg=sim_q,
                    delivered_qty_kg=deliv_q,
                    cancelled_qty_kg=canc_q,
                    open_pending_qty_kg=open_q,
                    unmet_qty_kg=unmet_q,
                    stockout_flag=bool(unmet_q > 0),
                    zero_order_flag=bool(ord_q == 0.0 and cell["total_order_count"] == 0),
                    avg_unit_price_vnd=avg_p,
                    demand_source_type=d_src,
                )
            )

    fact_weekly_vendor = pd.DataFrame(vendor_weekly_rows)

    # 8. Build MARKET weekly panel DIRECTLY from the exact same deduplicated vendor/transaction pool (162 series x 156 weeks = 25,272 rows)
    v_agg_for_market = (
        fact_weekly_vendor.groupby(["catalog_item_code", "region_code", "week_index"], sort=True)
        .agg(
            demo_order_count=("demo_order_count", "sum"),
            sim_order_count=("sim_order_count", "sum"),
            total_order_count=("total_order_count", "sum"),
            ordered_qty_kg=("ordered_qty_kg", lambda s: float(s.fillna(0.0).sum())),
            demo_ordered_qty_kg=("demo_ordered_qty_kg", "sum"),
            sim_ordered_qty_kg=("sim_ordered_qty_kg", "sum"),
            delivered_qty_kg=("delivered_qty_kg", lambda s: float(s.fillna(0.0).sum())),
            cancelled_qty_kg=("cancelled_qty_kg", "sum"),
            open_pending_qty_kg=("open_pending_qty_kg", "sum"),
            unmet_qty_kg=("unmet_qty_kg", "sum"),
            stockout_vendor_count=("stockout_flag", "sum"),
            open_vendor_count=("activity_state", lambda s: int((s != "NOT_YET_OPEN").sum())),
            contributing_vendor_count=("ordered_qty_kg", lambda s: int((s.fillna(0.0) > 0).sum())),
        )
    )
    m_agg_dict = v_agg_for_market.to_dict(orient="index")

    # Precompute market-level weighted avg demo/sim transaction prices per (code, reg, week)
    m_val_qty = (
        hist_active.groupby(["catalog_item_code", "region_code", "target_week", "source_type"], sort=True)
        .agg(val=("line_value_vnd", "sum"), qty=("qty_kg", "sum"))
    )
    m_price_dict = m_val_qty.to_dict(orient="index")

    # Precompute 13-week active contributing vendors BEFORE origin T=156 (weeks 143..155) per (code, region)
    # STRICTLY separate DEMO_TRANSACTION-only vs ALL (DEMO + SIMULATED)!
    w13_lo = origin_week_idx - 13
    w13_hi = origin_week_idx - 1
    tx_13w_active = hist_active[(hist_active["target_week"] >= w13_lo) & (hist_active["target_week"] <= w13_hi)]
    demo_13w_vendors = (
        tx_13w_active[tx_13w_active["source_type"] == "DEMO_TRANSACTION"]
        .groupby(["catalog_item_code", "region_code"])["vendor_id"]
        .nunique()
        .to_dict()
    )
    all_13w_vendors = (
        tx_13w_active.groupby(["catalog_item_code", "region_code"])["vendor_id"].nunique().to_dict()
    )

    market_weekly_rows: list[dict[str, Any]] = []
    direct_ext_obs_weeks_count = 0
    for code in sorted(kg_codes):
        cat = item_cat_map[code]
        cmd = item_cmd_map[code]
        base_p = int(round(float(item_median_price.get(code, 30000))))
        for reg in V21_REGIONS:
            v13_demo = int(demo_13w_vendors.get((code, reg), 0))
            v13_all = int(all_13w_vendors.get((code, reg), 0))
            for w in range(V21_N_WEEKS):
                ws = cal.at[w, "week_start"]
                cell = m_agg_dict.get((code, reg, w))
                ext_p, ext_prov, is_direct_obs = lookup_external_price_as_of(ext_refs, code, reg, w, week0)
                if is_direct_obs:
                    direct_ext_obs_weeks_count += 1

                demo_vq = m_price_dict.get((code, reg, w, "DEMO_TRANSACTION"))
                sim_vq = m_price_dict.get((code, reg, w, "SIMULATED"))
                demo_avg_p = int(round(demo_vq["val"] / demo_vq["qty"])) if (demo_vq and demo_vq["qty"] > 0) else None
                sim_avg_p = int(round(sim_vq["val"] / sim_vq["qty"])) if (sim_vq and sim_vq["qty"] > 0) else None

                if ext_p is not None and ext_prov == "DIRECT_OBSERVATION":
                    eff_price = ext_p
                    price_src = "EXTERNAL_REFERENCE_DIRECT"
                elif demo_avg_p is not None:
                    eff_price = demo_avg_p
                    price_src = "DEMO_TRANSACTION"
                elif ext_p is not None and ext_prov == "CARRIED_FORWARD":
                    eff_price = ext_p
                    price_src = "EXTERNAL_REFERENCE_CARRIED"
                elif ext_p is not None and ext_prov == "CROSS_REGION_PROXY":
                    eff_price = ext_p
                    price_src = "EXTERNAL_REFERENCE_CROSS_REGION"
                elif sim_avg_p is not None:
                    eff_price = sim_avg_p
                    price_src = "SIMULATED"
                else:
                    eff_price = base_p
                    price_src = "SIMULATED"

                ord_q = round(float(cell["ordered_qty_kg"]), 3) if cell else 0.0
                demo_q = round(float(cell["demo_ordered_qty_kg"]), 3) if cell else 0.0
                sim_q = round(float(cell["sim_ordered_qty_kg"]), 3) if cell else 0.0
                deliv_q = round(float(cell["delivered_qty_kg"]), 3) if cell else 0.0
                canc_q = round(float(cell["cancelled_qty_kg"]), 3) if cell else 0.0
                open_q = round(float(cell["open_pending_qty_kg"]), 3) if cell else 0.0
                unmet_q = round(float(cell["unmet_qty_kg"]), 3) if cell else 0.0
                demo_n = int(cell["demo_order_count"]) if cell else 0
                sim_n = int(cell["sim_order_count"]) if cell else 0
                tot_n = int(cell["total_order_count"]) if cell else 0
                open_vc = int(cell["open_vendor_count"]) if cell else 0
                contrib_vc = int(cell["contributing_vendor_count"]) if cell else 0
                stockout_vc = int(cell["stockout_vendor_count"]) if cell else 0

                if demo_n > 0 and sim_n > 0:
                    d_src = "MIXED_DEMO_AND_SIMULATED"
                elif demo_n > 0:
                    d_src = "DEMO_TRANSACTION"
                else:
                    d_src = "SIMULATED"

                market_weekly_rows.append(
                    dict(
                        scope="MARKET",
                        week_index=w,
                        week_start=ws,
                        catalog_item_code=code,
                        commodity_code=cmd,
                        category_slug=cat,
                        region_code=reg,
                        sale_unit="KG",
                        demo_order_count=demo_n,
                        sim_order_count=sim_n,
                        total_order_count=tot_n,
                        ordered_qty_kg=ord_q,
                        demo_ordered_qty_kg=demo_q,
                        sim_ordered_qty_kg=sim_q,
                        delivered_qty_kg=deliv_q,
                        cancelled_qty_kg=canc_q,
                        open_pending_qty_kg=open_q,
                        unmet_qty_kg=unmet_q,
                        stockout_flag=bool(unmet_q > 0),
                        stockout_vendor_count=stockout_vc,
                        zero_order_flag=bool(tot_n == 0),
                        open_vendor_count=open_vc,
                        contributing_vendor_count=contrib_vc,
                        active_vendors_13w_demo_only=v13_demo,
                        active_vendors_13w_all=v13_all,
                        market_public_eligible_demo_only=bool(v13_demo >= 3),
                        market_public_eligible_with_sim=bool(v13_all >= 3),
                        effective_price_vnd=eff_price,
                        demo_avg_price_vnd=demo_avg_p,
                        external_ref_price_vnd=ext_p,
                        external_ref_provenance=ext_prov,
                        external_ref_direct_obs_flag=is_direct_obs,
                        price_source_type=price_src,
                        demand_source_type=d_src,
                        is_tet_week=int(cal.at[w, "is_tet_week"]),
                        is_pre_tet=int(cal.at[w, "is_pre_tet"]),
                        weeks_to_tet=int(cal.at[w, "weeks_to_tet"]),
                    )
                )

    fact_weekly_market = pd.DataFrame(market_weekly_rows)

    # 9. Compute Commitments Table at rolling test origins (144..152) + future forecast origin T=156
    commitment_origins = [144, 148, 152, origin_week_idx]
    fact_commitments = compute_commitments_as_of(fact_tx, commitment_origins, week0, V21_HORIZONS)

    # 10. Compute per-series history sufficiency & 13-week vendor coverage report
    def classify_history(n_valid_weeks: int, has_pos: bool) -> str:
        if n_valid_weeks < 4 or not has_pos:
            return "INSUFFICIENT_HISTORY"
        if n_valid_weeks < 13:
            return "LOW_HISTORY"
        return "OK"

    vendor_series_rows = []
    for (vid, code, reg), g in fact_weekly_vendor.groupby(["vendor_id", "catalog_item_code", "region_code"], sort=True):
        valid = g[g["activity_state"] != "NOT_YET_OPEN"]
        n_valid = int(len(valid))
        pos = valid[valid["ordered_qty_kg"] > 0]
        demo_q = float(valid["demo_ordered_qty_kg"].sum())
        sim_q = float(valid["sim_ordered_qty_kg"].sum())
        tot_q = demo_q + sim_q
        vendor_series_rows.append(
            dict(
                vendor_id=vid,
                catalog_item_code=code,
                region_code=reg,
                is_active_listing_combo=bool(g["is_active_listing_combo"].iloc[0]),
                valid_history_weeks=n_valid,
                positive_order_weeks=int(len(pos)),
                zero_order_weeks=int(valid["zero_order_flag"].sum()),
                history_status=classify_history(n_valid, len(pos) > 0),
                demo_qty_kg=round(demo_q, 3),
                sim_qty_kg=round(sim_q, 3),
                sim_share_pct=round((sim_q / tot_q * 100.0), 2) if tot_q > 0 else 0.0,
            )
        )
    vendor_series_df = pd.DataFrame(vendor_series_rows)

    market_coverage_rows = []
    for (code, reg), g in fact_weekly_market.groupby(["catalog_item_code", "region_code"], sort=True):
        v13_demo = int(g["active_vendors_13w_demo_only"].iloc[0])
        v13_all = int(g["active_vendors_13w_all"].iloc[0])
        pos_demo = int((g["demo_ordered_qty_kg"] > 0).sum())
        pos_all = int((g["ordered_qty_kg"] > 0).sum())
        demo_q = float(g["demo_ordered_qty_kg"].sum())
        sim_q = float(g["sim_ordered_qty_kg"].sum())
        tot_q = demo_q + sim_q
        market_coverage_rows.append(
            dict(
                catalog_item_code=code,
                region_code=reg,
                active_vendors_13w_demo_only=v13_demo,
                active_vendors_13w_all=v13_all,
                market_public_eligible_demo_only=bool(v13_demo >= 3),
                market_public_eligible_with_sim=bool(v13_all >= 3),
                demo_positive_weeks=pos_demo,
                all_positive_weeks=pos_all,
                demo_only_history_status=classify_history(pos_demo, pos_demo > 0),
                all_history_status=classify_history(V21_N_WEEKS, pos_all > 0),
                demo_qty_kg=round(demo_q, 3),
                sim_qty_kg=round(sim_q, 3),
                sim_share_pct=round((sim_q / tot_q * 100.0), 2) if tot_q > 0 else 0.0,
            )
        )
    market_coverage_df = pd.DataFrame(market_coverage_rows)

    # 11. Built-in strict V2.1 verification assertions
    # Check 1: VENDOR sum == MARKET exact reconciliation across every (code, reg, week)
    v_sum = (
        fact_weekly_vendor.groupby(["catalog_item_code", "region_code", "week_index"], sort=True)[
            ["ordered_qty_kg", "demo_ordered_qty_kg", "sim_ordered_qty_kg", "delivered_qty_kg", "cancelled_qty_kg", "open_pending_qty_kg", "unmet_qty_kg"]
        ]
        .sum()
        .reset_index()
    )
    m_cmp = fact_weekly_market.merge(v_sum, on=["catalog_item_code", "region_code", "week_index"], suffixes=("_m", "_v"))
    max_vendor_market_diff = max(
        float((m_cmp[f"{c}_m"] - m_cmp[f"{c}_v"]).abs().max())
        for c in ("ordered_qty_kg", "demo_ordered_qty_kg", "sim_ordered_qty_kg", "delivered_qty_kg", "cancelled_qty_kg", "open_pending_qty_kg", "unmet_qty_kg")
    )

    # Check 2: VENDOR commitments sum == MARKET commitments at every (origin, h, code, reg)
    c_v = fact_commitments[fact_commitments["scope"] == "VENDOR"].groupby(
        ["origin_week", "horizon_h", "catalog_item_code", "region_code"], sort=True
    )[["committed_qty_kg", "committed_demo_qty_kg", "committed_sim_qty_kg"]].sum().reset_index()
    c_m = fact_commitments[fact_commitments["scope"] == "MARKET"][
        ["origin_week", "horizon_h", "catalog_item_code", "region_code", "committed_qty_kg", "committed_demo_qty_kg", "committed_sim_qty_kg"]
    ]
    c_cmp = c_m.merge(c_v, on=["origin_week", "horizon_h", "catalog_item_code", "region_code"], suffixes=("_m", "_v"))
    max_commit_diff = (
        max(
            float((c_cmp[f"{col}_m"] - c_cmp[f"{col}_v"]).abs().max())
            for col in ("committed_qty_kg", "committed_demo_qty_kg", "committed_sim_qty_kg")
        )
        if not c_cmp.empty
        else 0.0
    )

    # Check 3: Zero double-counting at VENDOR x item x region x week level
    vendor_overlap = int(
        ((fact_weekly_vendor["demo_ordered_qty_kg"] > 0) & (fact_weekly_vendor["sim_ordered_qty_kg"] > 0)).sum()
    )

    # Check 4: Zero created_week mismatch vs SQL VN week on demo lines
    sql_vn_by_id = {o["order_item_id"]: o["order_created_week_start_vn"] for o in order_lines_raw}
    demo_week_mismatches = sum(
        1
        for r in demo_tx_rows
        if week_start_from_index(r["created_week"], week0).isoformat() != sql_vn_by_id.get(r["transaction_id"])
    )

    # Check 5: Forward commitments (target_week in 156..159) exist from preorders created < T=156
    forward_commit_rows = int((fact_commitments["origin_week"] == origin_week_idx).sum())

    checks = {
        "mapping_codes_unique": len(dim_items) == len(all_item_codes) == len(mapping["items"]),
        "eligible_units_kg": bool((kg_items["sale_unit"] == "KG").all()),
        "excluded_items_have_reason": bool(dim_items.loc[~dim_items["forecast_eligible"], "exclude_reason"].ne("").all()),
        "tea_item_kg_included_and_box_excluded": bool(
            dim_items.loc[dim_items["catalog_item_code"] == "KGC-TEA-010", "forecast_eligible"].iloc[0]
            and not dim_items.loc[dim_items["catalog_item_code"] == "KGC-TEA-009", "forecast_eligible"].iloc[0]
        ),
        "market_series_match": int(fact_weekly_market.groupby(["catalog_item_code", "region_code"]).ngroups) == len(kg_codes) * len(V21_REGIONS),
        "market_rows_match": len(fact_weekly_market) == len(kg_codes) * len(V21_REGIONS) * V21_N_WEEKS,
        "active_vendor_combos_unique": not active_vendor_combos.duplicated(["vendor_id", "catalog_item_code", "region_code"]).any(),
        "zero_demo_vn_week_mismatch": demo_week_mismatches == 0,
        "zero_unmapped_in_3_regions": bool(set(fact_tx["region_code"].unique()) <= set(V21_REGIONS)),
        "zero_double_counting_vendor_cells": vendor_overlap == 0,
        "vendor_sum_equals_market_exact": max_vendor_market_diff < 1e-6,
        "vendor_commitments_equal_market_exact": max_commit_diff < 1e-6,
        "no_created_week_ge_origin_t": bool((fact_tx["created_week"] < origin_week_idx).all()),
        "created_le_target_week": bool((fact_tx["created_week"] <= fact_tx["target_week"]).all()),
        "tx_qty_ge_moq": bool((fact_tx["qty_kg"] + 1e-6 >= fact_tx["moq_kg"]).all()),
        "delivered_only_with_evidence": bool(
            (fact_tx.loc[~fact_tx["has_delivery_evidence"], "delivered_qty_kg"] == 0.0).all()
        ),
    }

    # 12. Write all V2.1 artifacts (Parquet + CSV)
    quarantine_df = pd.DataFrame(
        quarantine_rows,
        columns=[
            "quarantine_reason", "order_item_id", "vendor_order_id", "parent_order_id",
            "order_number", "vendor_id", "product_id", "sku", "catalog_item_code",
            "sale_unit", "raw_province", "quantity",
        ],
    )
    post_origin_df = pd.DataFrame(post_origin_demo_rows)
    if post_origin_df.empty:
        post_origin_df = pd.DataFrame(columns=list(fact_tx.columns))
    vendor_profiles_df = pd.DataFrame(sorted(vendor_profiles.values(), key=lambda x: x["vendor_id"]))

    written_files = [
        ("dim_items_61.csv", lambda p: dim_items.to_csv(p, index=False)),
        ("dim_vendors_v21.csv", lambda p: dim_vendors.to_csv(p, index=False)),
        ("dim_vendor_profiles_sim_v21.csv", lambda p: vendor_profiles_df.to_csv(p, index=False)),
        ("dim_vendor_service_areas_v21.csv", lambda p: dim_service_areas.to_csv(p, index=False)),
        ("dim_products_v21.csv", lambda p: dim_products.to_csv(p, index=False)),
        ("dim_calendar_v21.csv", lambda p: cal.to_csv(p, index=False)),
        ("fact_price_references_v21.csv", lambda p: fact_price_refs.to_csv(p, index=False)),
        ("fact_inventory_snapshot_t_v21.csv", lambda p: fact_inv_snap.to_csv(p, index=False)),
        ("quarantine_order_lines_v21.csv", lambda p: quarantine_df.to_csv(p, index=False)),
        ("post_origin_demo_lines_v21.csv", lambda p: post_origin_df.to_csv(p, index=False)),
        ("report_market_coverage_v21.csv", lambda p: market_coverage_df.to_csv(p, index=False)),
        ("report_vendor_series_v21.csv", lambda p: vendor_series_df.to_csv(p, index=False)),
        ("fact_transactions_v21.parquet", lambda p: fact_tx.to_parquet(p, index=False)),
        ("fact_weekly_vendor_v21.parquet", lambda p: fact_weekly_vendor.to_parquet(p, index=False)),
        ("fact_weekly_market_v21.parquet", lambda p: fact_weekly_market.to_parquet(p, index=False)),
        ("fact_weekly_market_v21.csv", lambda p: fact_weekly_market.to_csv(p, index=False)),
        ("fact_commitments_v21.parquet", lambda p: fact_commitments.to_parquet(p, index=False)),
    ]

    output_checksums: dict[str, str] = {}
    for fname, writer in written_files:
        fpath = out_dir / fname
        writer(fpath)
        output_checksums[fname] = _file_sha256(fpath)

    # 13. Build truthful readiness & reconciliation manifest
    demo_tx_df = fact_tx[fact_tx["source_type"] == "DEMO_TRANSACTION"]
    sim_tx_df = fact_tx[fact_tx["source_type"] == "SIMULATED"]

    manifest = {
        "version": "2.1.0",
        "seed": int(seed),
        "timezone": "Asia/Ho_Chi_Minh",
        "originWeekIndex": origin_week_idx,
        "originWeekStart": origin_dt.isoformat(),
        "historyWeek0": week0.isoformat(),
        "historyWeekLast": week_start_from_index(V21_N_WEEKS - 1, week0).isoformat(),
        "nHistoryWeeks": V21_N_WEEKS,
        "regions": V21_REGIONS,
        "inputDigest": export_meta.get("inputDigest", ""),
        "counts": {
            "dimItemsTotal": int(len(dim_items)),
            "dimItemsKgEligible": int(dim_items["forecast_eligible"].sum()),
            "dimItemsExcludedNonKg": int((~dim_items["forecast_eligible"]).sum()),
            "dimVendors": int(len(dim_vendors)),
            "dimProducts": int(len(dim_products)),
            "activeVendorItemRegionCombos": int(len(active_vendor_combos)),
            "totalVendorSeriesExported": int(len(vendor_series_df)),
            "marketSeries": int(len(market_coverage_df)),
            "marketWeeklyRows": int(len(fact_weekly_market)),
            "vendorWeeklyRows": int(len(fact_weekly_vendor)),
            "commitmentRows": int(len(fact_commitments)),
            "forwardCommitmentRowsAtT": forward_commit_rows,
            "transactionRowsTotal": int(len(fact_tx)),
            "transactionRowsDemo": int(len(demo_tx_df)),
            "transactionRowsSimulated": int(len(sim_tx_df)),
            "demoDeliveredRows": int(demo_tx_df["has_delivery_evidence"].sum()),
            "demoOpenPendingRows": int((~demo_tx_df["has_delivery_evidence"] & (demo_tx_df["status"] == "ACTIVE")).sum()),
            "demoTotalOrderedKg": round(float(demo_tx_df.loc[demo_tx_df["status"] == "ACTIVE", "qty_kg"].sum()), 3),
            "demoTotalDeliveredKg": round(float(demo_tx_df["delivered_qty_kg"].sum()), 3),
            "demoTotalOpenPendingKg": round(float(demo_tx_df["open_pending_qty_kg"].sum()), 3),
            "simTotalOrderedKg": round(float(sim_tx_df.loc[sim_tx_df["status"] == "ACTIVE", "qty_kg"].sum()), 3),
            "simCancelledRows": int((sim_tx_df["status"] == "CANCELLED").sum()),
            "quarantinedUnmappedRegionRows": int((quarantine_df["quarantine_reason"] == "UNMAPPED_REGION").sum()),
            "quarantinedUnmappedRegionKg": round(float(quarantine_df.loc[quarantine_df["quarantine_reason"] == "UNMAPPED_REGION", "quantity"].sum()), 3),
            "quarantinedOwnershipMismatchRows": int((quarantine_df["quarantine_reason"] == "OWNERSHIP_OR_LINKAGE_MISMATCH").sum()),
            "postOriginDemoRowsExcludedFromPreT": int(len(post_origin_demo_rows)),
            "postOriginDemoKgExcludedFromPreT": round(float(sum(r["qty_kg"] for r in post_origin_demo_rows)), 3),
            "excludedNonKgOrderLines": int(len(non_kg_order_rows)),
            "externalRefIndependentObservationsInDb": int(len(ext_refs)),
            "externalRefDistinctKgItems": int(len(ext_items_set & kg_codes)),
            "marketPriceSourceBreakdown": fact_weekly_market["price_source_type"].value_counts().to_dict(),
        },
        "reconciliation": {
            "demoVnWeekMismatches": demo_week_mismatches,
            "maxVendorToMarketKgDiff": max_vendor_market_diff,
            "maxVendorToMarketCommitmentDiff": max_commit_diff,
            "vendorCellDemoSimOverlap": vendor_overlap,
        },
        "readiness": {
            "vendorSeriesByHistoryStatus": vendor_series_df["history_status"].value_counts().to_dict(),
            "marketSeriesEligible3VendorsDemoOnly13w": int(market_coverage_df["market_public_eligible_demo_only"].sum()),
            "marketSeriesEligible3VendorsWithSim13w": int(market_coverage_df["market_public_eligible_with_sim"].sum()),
            "marketSeriesDemoOnlyHistoryStatus": market_coverage_df["demo_only_history_status"].value_counts().to_dict(),
            "marketSeriesWithSimHistoryStatus": market_coverage_df["all_history_status"].value_counts().to_dict(),
            "demoPreorderRowsCount": int((demo_tx_df["order_type"] == "PREORDER").sum()),
            "simPreorderAndRecurringRowsCount": int(sim_tx_df["order_type"].isin(["PREORDER", "RECURRING"]).sum()),
        },
        "simulationAssumptions": [
            "Lịch sử mô phỏng (SIMULATED) trước mốc tạo tài khoản DB demo giả định lộ trình gia nhập nhiều năm (18 Vendor mở tuần 0, 4 Vendor giữa kỳ tuần 60..102, 2 Vendor LOW_HISTORY tuần 146..149, 1 Vendor COLD_START tuần 154) nhằm kiểm thử đủ các nhánh OK / LOW_HISTORY / INSUFFICIENT_HISTORY của AI-01.",
            "Mọi ô (vendor_id, catalog_item_code, region_code, week) đã có giao dịch DEMO_TRANSACTION đều KHÔNG sinh thêm giao dịch SIMULATED để tránh cộng trùng.",
            "Đơn PREORDER sử dụng thời gian chuẩn bị đã lưu tại lúc tạo đơn (preorder_lead_days_snapshot). Đơn thiếu snapshot dùng tuần đặt và ghi nhãn CREATED_WEEK_FALLBACK.",
            "Tồn kho và giữ chỗ chỉ xuất dưới dạng snapshot tại mốc T (fact_inventory_snapshot_t_v21.csv), không sao chép ngược về 156 tuần lịch sử và không nhân theo 3 miền.",
        ],
        "checks": checks,
        "allChecksPassed": all(checks.values()),
        "outputChecksums": output_checksums,
    }
    (out_dir / "manifest_v21.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Kaggri Trade Data V2.1 Generator (AI-01 Dual Scope)")
    root = Path(__file__).resolve().parents[1]
    parser.add_argument("--export-dir", type=Path, default=root / "data" / "v2_1_db_export")
    parser.add_argument("--out-dir", type=Path, default=root / "data" / "v2_1_156w")
    parser.add_argument("--origin-t", type=str, default="2026-12-21")
    parser.add_argument("--seed", type=int, default=20261221)
    args = parser.parse_args()
    manifest = generate_v21_dataset(args.export_dir, args.out_dir, args.origin_t, args.seed)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    if not manifest["allChecksPassed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
