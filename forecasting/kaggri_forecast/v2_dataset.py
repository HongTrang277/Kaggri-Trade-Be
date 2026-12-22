"""Bộ sinh tập dữ liệu thực nghiệm Data V2 (156 tuần x 54 mặt hàng kg x 3 miền) đồng bộ với DB Kaggri Trade.

Nguyên tắc khoa học và chống rò rỉ dữ liệu:
1. Định danh (product_id, sku, vendor_id, catalog_item_code, commodity_code, variety_code, grade_code)
   lấy trực tiếp từ bản xuất chỉ đọc của database kaggri_pbl6_demo (data/v2_db_export/).
2. Giữ đủ 61 mặt hàng trong dim_items_61.csv; chỉ 54 mặt hàng đơn vị KG có forecast_eligible = True
   được đưa vào bảng chuỗi thời gian 156 tuần; 7 mặt hàng ngoài kg (PIECE/BUNCH/BOX) bị loại rõ ràng kèm lý do.
3. Ba nguồn dữ liệu được tách biệt hoàn toàn:
   - EXTERNAL_REFERENCE: giá tham chiếu công khai Việt Nam (chỉ áp dụng từ tuần >= ngày công bố/quan sát, không rò rỉ tương lai).
   - DEMO_TRANSACTION: giao dịch phát sinh thực tế trong kaggri_pbl6_demo (không cộng trùng vào phần mô phỏng).
   - SIMULATED: phần lịch sử mở rộng cho các tuần/ô chưa có giao dịch demo hoặc chưa có giá tham chiếu công khai.
4. Phân biệt rõ:
   - requested_qty_kg, fulfilled_qty_kg, unmet_qty_kg (thiếu hàng/từ chối), stockout_flag, zero_order_flag.
   - Mùa vụ theo danh mục, hiệu ứng Tết Nguyên đán, co giãn cầu theo giá và chênh lệch vùng miền.
"""
from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .domain import CATEGORY_PROFILES, TET_DATES, HOLIDAYS

# 156 tuần kết thúc ngay tuần hiện tại của mốc demo (tuần 0 = thứ Hai 2023-12-25 -> tuần 155 = thứ Hai 2026-12-14)
V2_WEEK0 = date(2023, 12, 25)
V2_N_WEEKS = 156
V2_REGIONS = ["NORTH", "CENTRAL", "SOUTH"]
V2_REGION_MARKET_MULT = {"NORTH": 1.00, "CENTRAL": 0.90, "SOUTH": 1.15}
V2_REGION_PRICE_MULT = {"NORTH": 1.03, "CENTRAL": 0.96, "SOUTH": 1.00}


def v2_week_start(idx: int) -> date:
    return V2_WEEK0 + timedelta(weeks=int(idx))


def v2_week_index(d: date | str | pd.Timestamp) -> int:
    dt = pd.Timestamp(d).date()
    return (dt - V2_WEEK0).days // 7


def build_v2_calendar(n_weeks: int = V2_N_WEEKS) -> pd.DataFrame:
    tet_weeks = np.array([v2_week_index(d) for d in TET_DATES])
    rows = []
    for w in range(n_weeks):
        ws = v2_week_start(w)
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
            )
        )
    return pd.DataFrame(rows)


def _ar1(rng: np.random.Generator, length: int, phi: float, sd: float) -> np.ndarray:
    z = np.zeros(length, dtype=float)
    eps = rng.normal(0.0, sd, length)
    for t in range(1, length):
        z[t] = phi * z[t - 1] + eps[t]
    return z


def generate_v2_dataset(
    export_dir: Path,
    out_dir: Path,
    seed: int = 20261221,
) -> dict[str, Any]:
    """Đọc dữ liệu xuất từ DB demo và sinh bộ dữ liệu thực nghiệm 156 tuần x 54 mặt hàng kg x 3 miền."""
    out_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)

    mapping = json.loads((export_dir / "mapping_61.json").read_text(encoding="utf-8"))
    vendors_raw = json.loads((export_dir / "vendors.json").read_text(encoding="utf-8"))
    products_raw = json.loads((export_dir / "products.json").read_text(encoding="utf-8"))
    orders_raw = json.loads((export_dir / "demo_orders.json").read_text(encoding="utf-8"))
    refs_raw = json.loads((export_dir / "price_references.json").read_text(encoding="utf-8"))

    cal = build_v2_calendar(V2_N_WEEKS)
    woy = cal["week_of_year"].to_numpy()
    wtt = cal["weeks_to_tet"].to_numpy()
    hol = cal["is_holiday_week"].to_numpy()
    t_arr = np.arange(V2_N_WEEKS)

    # 1. Dimension tables (100% real DB identifiers)
    ext_refs = [r for r in refs_raw if r.get("sourceType") == "EXTERNAL_REFERENCE"]
    ext_items_set = {r["catalogItemCode"] for r in ext_refs}

    dim_items_rows = []
    for it in mapping["items"]:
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
                forecast_eligible=bool(it["forecastEligible"] and it["saleUnit"] == "KG"),
                exclude_reason=it.get("excludeReason") or "",
                has_external_price_ref=it["catalogItemCode"] in ext_items_set,
            )
        )
    dim_items = pd.DataFrame(dim_items_rows)
    dim_vendors = pd.DataFrame(vendors_raw)
    dim_products = pd.DataFrame(products_raw)
    fact_price_refs = pd.DataFrame(refs_raw)

    # Active public products grouped by catalog_item_code (only KG eligible)
    kg_items = dim_items[dim_items["forecast_eligible"]].reset_index(drop=True)
    kg_codes = set(kg_items["catalog_item_code"])

    pub_products = dim_products[
        (dim_products["is_public"] == True) & (dim_products["catalog_item_code"].isin(kg_codes))  # noqa: E712
    ].copy()
    prods_by_item: dict[str, list[dict[str, Any]]] = {}
    for row in pub_products.to_dict(orient="records"):
        prods_by_item.setdefault(row["catalog_item_code"], []).append(row)

    # 2. Index real DEMO_TRANSACTION order lines (strictly within week 0..155, KG items only)
    demo_lines: list[dict[str, Any]] = []
    demo_agg: dict[tuple[str, str, int], dict[str, Any]] = {}
    for o in orders_raw:
        code = o.get("catalog_item_code")
        if code not in kg_codes:
            continue
        if o.get("sale_unit") != "KG":
            continue
        region = o.get("region_code") if o.get("region_code") in V2_REGIONS else "CENTRAL"
        c_week = v2_week_index(o["order_created_at"])
        t_week = v2_week_index(o.get("delivered_at") or o["order_created_at"])
        if c_week < 0 or c_week >= V2_N_WEEKS:
            continue
        t_week = max(c_week, min(V2_N_WEEKS - 1, t_week))
        qty_kg = float(o["quantity"])
        unit_price = int(o["unit_price_vnd"])
        moq_kg = float(o.get("moq_snapshot") or 1.0)
        demo_lines.append(
            dict(
                transaction_id=o["order_item_id"],
                parent_order_id=o["parent_order_id"],
                order_number=o["order_number"],
                catalog_item_code=code,
                product_id=o["product_id"],
                sku=o["sku"],
                vendor_id=o["vendor_id"],
                region_code=region,
                created_week=c_week,
                target_week=t_week,
                week_start=v2_week_start(t_week).isoformat(),
                qty_kg=round(qty_kg, 3),
                moq_kg=round(moq_kg, 3),
                unit_price_vnd=unit_price,
                line_value_vnd=int(round(qty_kg * unit_price)),
                source_type="DEMO_TRANSACTION",
            )
        )
        key = (code, region, t_week)
        slot = demo_agg.setdefault(
            key,
            dict(order_ids=set(), qty_kg=0.0, value_vnd=0.0, vendors=set()),
        )
        slot["order_ids"].add(o["parent_order_id"])
        slot["qty_kg"] += qty_kg
        slot["value_vnd"] += qty_kg * unit_price
        slot["vendors"].add(o["vendor_id"])

    # 3. Index EXTERNAL_REFERENCE prices strictly by observation/publication week (anti-leakage: only visible at week >= known_week)
    ext_by_item_region: dict[tuple[str, str], list[tuple[int, int]]] = {}
    ext_by_item_any: dict[str, list[tuple[int, int]]] = {}
    for r in ext_refs:
        code = r["catalogItemCode"]
        known_dt = r.get("publishedDate") or r["observedDate"]
        known_w = v2_week_index(known_dt)
        price = int(r["priceVnd"])
        reg = r.get("regionCode")
        if reg in V2_REGIONS:
            ext_by_item_region.setdefault((code, reg), []).append((known_w, price))
        ext_by_item_any.setdefault(code, []).append((known_w, price))
    for lst in ext_by_item_region.values():
        lst.sort(key=lambda x: x[0])
    for lst in ext_by_item_any.values():
        lst.sort(key=lambda x: x[0])

    def lookup_ext_price(code: str, region: str, week_idx: int) -> int | None:
        # Strict anti-leakage: only use external observations whose known_week <= week_idx
        candidates = [p for kw, p in ext_by_item_region.get((code, region), []) if kw <= week_idx]
        if candidates:
            return candidates[-1]
        any_cand = [p for kw, p in ext_by_item_any.get(code, []) if kw <= week_idx]
        if any_cand:
            return any_cand[-1]
        return None

    # 4. Generate 156-week x 54 kg items x 3 regions panel + non-overlapping simulated transaction lines
    weekly_rows: list[dict[str, Any]] = []
    sim_tx_rows: list[dict[str, Any]] = []
    sim_tx_seq = 1

    for _, it in kg_items.iterrows():
        code = it["catalog_item_code"]
        cat = it["category_slug"]
        pf = CATEGORY_PROFILES.get(cat, CATEGORY_PROFILES["vegetables"])
        item_prods = prods_by_item.get(code, [])
        if not item_prods:
            continue
        base_db_price = float(np.median([p["unit_price_vnd"] for p in item_prods]))
        base_moq = float(np.median([p["moq"] for p in item_prods]))
        active_vendors_n = len({p["vendor_id"] for p in item_prods})

        # Category seasonality + Tet uplift + slight inflation drift
        season_dem = np.exp(pf["demand_amp"] * np.cos(2 * np.pi * (woy - pf["demand_peak"]) / 52.18))
        season_price = np.exp(-pf["price_amp"] * np.cos(2 * np.pi * (woy - pf["supply_peak"]) / 52.18))
        u = pf["tet_uplift"]
        tet_shape = {4: 1 + 0.3 * u, 3: 1 + 0.6 * u, 2: 1 + 1.0 * u, 1: 1 + 0.8 * u, 0: 0.45, -1: 0.75}
        tet_mult = np.array([tet_shape.get(int(x), 1.0) for x in wtt], dtype=float)
        hol_mult = np.where(hol == 1, 0.88, 1.0)
        infl = np.exp(0.03 * (t_arr - (V2_N_WEEKS - 1)) / 52.0)

        for region in V2_REGIONS:
            reg_price_noise = np.exp(_ar1(rng, V2_N_WEEKS, 0.75, 0.035))
            reg_dem_noise = np.exp(_ar1(rng, V2_N_WEEKS, 0.65, 0.16))
            reg_supply_cap_noise = np.exp(_ar1(rng, V2_N_WEEKS, 0.55, 0.14))

            base_weekly_orders = max(1.4, 3.2 * V2_REGION_MARKET_MULT[region] * (1.0 + 0.08 * (active_vendors_n - 3)))

            for w in range(V2_N_WEEKS):
                ext_p = lookup_ext_price(code, region, w)
                demo_slot = demo_agg.get((code, region, w))

                sim_p = int(
                    max(
                        1000,
                        round(
                            (base_db_price * V2_REGION_PRICE_MULT[region] * season_price[w] * infl[w] * reg_price_noise[w])
                            / 100.0
                        )
                        * 100,
                    )
                )

                # Determine effective price and truthful source label
                if demo_slot is not None and demo_slot["qty_kg"] > 0:
                    demo_avg_p = int(round(demo_slot["value_vnd"] / demo_slot["qty_kg"]))
                else:
                    demo_avg_p = None

                if ext_p is not None:
                    eff_price = ext_p
                    price_src = "EXTERNAL_REFERENCE"
                elif demo_avg_p is not None:
                    eff_price = demo_avg_p
                    price_src = "DEMO_TRANSACTION"
                else:
                    eff_price = sim_p
                    price_src = "SIMULATED"

                # NO DOUBLE-COUNTING: if a cell already has live DEMO_TRANSACTION orders,
                # record demo demand directly and set simulated demand to 0 for that cell!
                if demo_slot is not None and len(demo_slot["order_ids"]) > 0:
                    demo_n = len(demo_slot["order_ids"])
                    demo_q = round(demo_slot["qty_kg"], 3)
                    weekly_rows.append(
                        dict(
                            week_index=w,
                            week_start=cal.at[w, "week_start"],
                            catalog_item_code=code,
                            commodity_code=it["commodity_code"],
                            category_slug=cat,
                            region_code=region,
                            sale_unit="KG",
                            demo_order_count=demo_n,
                            demo_qty_kg=demo_q,
                            demo_avg_price_vnd=demo_avg_p,
                            sim_order_count=0,
                            sim_requested_qty_kg=0.0,
                            sim_fulfilled_qty_kg=0.0,
                            sim_unmet_qty_kg=0.0,
                            total_order_count=demo_n,
                            total_requested_qty_kg=demo_q,
                            total_fulfilled_qty_kg=demo_q,
                            total_unmet_qty_kg=0.0,
                            stockout_flag=False,
                            zero_order_flag=False,
                            effective_price_vnd=eff_price,
                            external_ref_price_vnd=ext_p,
                            price_source_type=price_src,
                            demand_source_type="DEMO_TRANSACTION",
                            is_tet_week=int(cal.at[w, "is_tet_week"]),
                            is_pre_tet=int(cal.at[w, "is_pre_tet"]),
                            weeks_to_tet=int(cal.at[w, "weeks_to_tet"]),
                            active_vendor_count=active_vendors_n,
                        )
                    )
                    continue

                # Simulated weekly demand (only for cells without live demo orders -> strictly no overlap)
                price_ratio = eff_price / max(1.0, base_db_price)
                price_eff = float(np.clip(price_ratio ** pf["elasticity"], 0.5, 1.8))
                lam_orders = (
                    base_weekly_orders
                    * season_dem[w]
                    * tet_mult[w]
                    * hol_mult[w]
                    * price_eff
                    * reg_dem_noise[w]
                )
                # Occasional natural zero-order weeks (especially Tet week or slow weeks)
                n_ord = int(rng.poisson(max(0.05, lam_orders)))

                if n_ord == 0:
                    req_q = 0.0
                    ful_q = 0.0
                    unmet_q = 0.0
                    is_stockout = False
                else:
                    # Generate individual simulated transaction lines >= MOQ
                    line_qtys = []
                    for _k in range(n_ord):
                        prod = item_prods[int(rng.integers(0, len(item_prods)))]
                        p_moq = max(1.0, float(prod["moq"]))
                        mult = 1.0 if rng.random() < 0.22 else float(1.25 + rng.exponential(1.35))
                        q_line = float(max(p_moq, round(p_moq * mult)))
                        line_qtys.append((prod, p_moq, q_line))
                    req_q = round(sum(x[2] for x in line_qtys), 3)

                    # Realistic occasional stockout (~6% of active weeks during high demand)
                    supply_cap = base_weekly_orders * base_moq * 3.8 * reg_supply_cap_noise[w]
                    if rng.random() < 0.06 and req_q > supply_cap * 0.55:
                        ful_ratio = float(rng.uniform(0.45, 0.85))
                        ful_q = round(req_q * ful_ratio, 3)
                        unmet_q = round(max(0.0, req_q - ful_q), 3)
                        is_stockout = unmet_q > 0.0
                    else:
                        ful_q = req_q
                        unmet_q = 0.0
                        is_stockout = False

                    # Emit transaction-level lines (strictly created_week <= target_week <= 155)
                    for prod, p_moq, q_line in line_qtys:
                        lead = int(rng.choice([0, 0, 0, 1, 2]))
                        c_wk = max(0, w - lead)
                        sim_tx_rows.append(
                            dict(
                                transaction_id=f"SIM-V2-{sim_tx_seq:07d}",
                                parent_order_id=f"SIM-PO-{w:03d}-{sim_tx_seq:07d}",
                                order_number=f"SIM-PO-{w:03d}-{sim_tx_seq:07d}",
                                catalog_item_code=code,
                                product_id=prod["product_id"],
                                sku=prod["sku"],
                                vendor_id=prod["vendor_id"],
                                region_code=region,
                                created_week=c_wk,
                                target_week=w,
                                week_start=cal.at[w, "week_start"],
                                qty_kg=round(q_line, 3),
                                moq_kg=round(p_moq, 3),
                                unit_price_vnd=eff_price,
                                line_value_vnd=int(round(q_line * eff_price)),
                                source_type="SIMULATED",
                            )
                        )
                        sim_tx_seq += 1

                weekly_rows.append(
                    dict(
                        week_index=w,
                        week_start=cal.at[w, "week_start"],
                        catalog_item_code=code,
                        commodity_code=it["commodity_code"],
                        category_slug=cat,
                        region_code=region,
                        sale_unit="KG",
                        demo_order_count=0,
                        demo_qty_kg=0.0,
                        demo_avg_price_vnd=None,
                        sim_order_count=n_ord,
                        sim_requested_qty_kg=req_q,
                        sim_fulfilled_qty_kg=ful_q,
                        sim_unmet_qty_kg=unmet_q,
                        total_order_count=n_ord,
                        total_requested_qty_kg=req_q,
                        total_fulfilled_qty_kg=ful_q,
                        total_unmet_qty_kg=unmet_q,
                        stockout_flag=is_stockout,
                        zero_order_flag=(n_ord == 0),
                        effective_price_vnd=eff_price,
                        external_ref_price_vnd=ext_p,
                        price_source_type=price_src,
                        demand_source_type="SIMULATED",
                        is_tet_week=int(cal.at[w, "is_tet_week"]),
                        is_pre_tet=int(cal.at[w, "is_pre_tet"]),
                        weeks_to_tet=int(cal.at[w, "weeks_to_tet"]),
                        active_vendor_count=active_vendors_n,
                    )
                )

    fact_weekly = pd.DataFrame(weekly_rows)
    fact_tx = pd.DataFrame(demo_lines + sim_tx_rows)

    # 5. Built-in scientific & anti-leakage checks
    checks = {
        "items_total_61": len(dim_items) == 61,
        "kg_items_54": int(dim_items["forecast_eligible"].sum()) == 54,
        "excluded_non_kg_7": int((~dim_items["forecast_eligible"]).sum()) == 7,
        "excluded_have_reasons": bool((dim_items.loc[~dim_items["forecast_eligible"], "exclude_reason"].str.len() > 0).all()),
        "series_count_162": int(fact_weekly.groupby(["catalog_item_code", "region_code"]).ngroups) == 162,
        "weeks_per_series_156": int(fact_weekly.groupby(["catalog_item_code", "region_code"])["week_index"].nunique().min()) == 156,
        "weekly_rows_25272": len(fact_weekly) == 25272,
        "no_double_counting_demo_and_sim": bool(
            ((fact_weekly["demo_qty_kg"] > 0) & (fact_weekly["sim_requested_qty_kg"] > 0)).sum() == 0
        ),
        "fulfilled_le_requested": bool((fact_weekly["total_fulfilled_qty_kg"] <= fact_weekly["total_requested_qty_kg"] + 1e-6).all()),
        "unmet_balance_exact": bool(
            np.allclose(
                fact_weekly["total_requested_qty_kg"] - fact_weekly["total_fulfilled_qty_kg"],
                fact_weekly["total_unmet_qty_kg"],
                atol=1e-3,
            )
        ),
        "zero_order_flag_consistent": bool(
            (fact_weekly["zero_order_flag"] == (fact_weekly["total_order_count"] == 0)).all()
        ),
        "temporal_no_future_weeks": bool(
            (fact_weekly["week_index"].max() <= V2_N_WEEKS - 1)
            and (fact_tx["created_week"].max() <= V2_N_WEEKS - 1)
            and (fact_tx["target_week"].max() <= V2_N_WEEKS - 1)
            and (fact_tx["created_week"] <= fact_tx["target_week"]).all()
        ),
        "tx_qty_ge_moq": bool((fact_tx["qty_kg"] + 1e-6 >= fact_tx["moq_kg"]).all()),
        "tx_product_ids_exist_in_db": bool(set(fact_tx["product_id"]).issubset(set(dim_products["product_id"]))),
    }

    # 6. Write outputs (Parquet + CSV)
    dim_items.to_csv(out_dir / "dim_items_61.csv", index=False)
    dim_vendors.to_csv(out_dir / "dim_vendors_v2.csv", index=False)
    dim_products.to_csv(out_dir / "dim_products_v2.csv", index=False)
    cal.to_csv(out_dir / "dim_calendar_156w.csv", index=False)
    fact_price_refs.to_csv(out_dir / "fact_price_references_v2.csv", index=False)
    fact_weekly.to_parquet(out_dir / "fact_weekly_item_region_v2.parquet", index=False)
    fact_weekly.to_csv(out_dir / "fact_weekly_item_region_v2.csv", index=False)
    fact_tx.to_parquet(out_dir / "fact_transactions_v2.parquet", index=False)

    manifest = {
        "version": "2.0.0",
        "seed": seed,
        "week0": V2_WEEK0.isoformat(),
        "weekLast": v2_week_start(V2_N_WEEKS - 1).isoformat(),
        "nWeeks": V2_N_WEEKS,
        "regions": V2_REGIONS,
        "counts": {
            "dimItemsTotal": int(len(dim_items)),
            "dimItemsKgEligible": int(dim_items["forecast_eligible"].sum()),
            "dimItemsExcludedNonKg": int((~dim_items["forecast_eligible"]).sum()),
            "dimVendors": int(len(dim_vendors)),
            "dimProducts": int(len(dim_products)),
            "weeklySeries": int(fact_weekly.groupby(["catalog_item_code", "region_code"]).ngroups),
            "weeklyRows": int(len(fact_weekly)),
            "weeklyDemoRows": int((fact_weekly["demand_source_type"] == "DEMO_TRANSACTION").sum()),
            "weeklySimulatedRows": int((fact_weekly["demand_source_type"] == "SIMULATED").sum()),
            "weeklyStockoutRows": int(fact_weekly["stockout_flag"].sum()),
            "weeklyZeroOrderRows": int(fact_weekly["zero_order_flag"].sum()),
            "transactionRowsTotal": int(len(fact_tx)),
            "transactionRowsDemo": int((fact_tx["source_type"] == "DEMO_TRANSACTION").sum()),
            "transactionRowsSimulated": int((fact_tx["source_type"] == "SIMULATED").sum()),
            "priceSourceBreakdown": fact_weekly["price_source_type"].value_counts().to_dict(),
        },
        "excludedItems": dim_items.loc[~dim_items["forecast_eligible"], ["catalog_item_code", "product_name", "sale_unit", "exclude_reason"]].to_dict(orient="records"),
        "checks": checks,
        "allChecksPassed": all(checks.values()),
        "files": [
            "dim_items_61.csv",
            "dim_vendors_v2.csv",
            "dim_products_v2.csv",
            "dim_calendar_156w.csv",
            "fact_price_references_v2.csv",
            "fact_weekly_item_region_v2.parquet",
            "fact_weekly_item_region_v2.csv",
            "fact_transactions_v2.parquet",
            "manifest_v2.json",
        ],
    }
    (out_dir / "manifest_v2.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    export_dir = root / "data" / "v2_db_export"
    out_dir = root / "data" / "v2_156w"
    manifest = generate_v2_dataset(export_dir, out_dir)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    if not manifest["allChecksPassed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

