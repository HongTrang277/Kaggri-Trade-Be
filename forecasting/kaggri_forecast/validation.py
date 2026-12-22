"""Kiểm tra tính hợp lệ: dữ liệu mô phỏng, phân chia thời gian / rò rỉ thông tin, kết quả dự báo."""
from __future__ import annotations

import copy

import numpy as np
import pandas as pd

from .demand_features import FEATURES, build_features


def _chk(name, ok, detail=""):
    return dict(check=name, passed=bool(ok), detail=str(detail))


def check_data(t: dict, H: int) -> list[dict]:
    out = []
    ob, fd, inv = t["fact_order_book"], t["fact_demand_weekly"], t["fact_inventory_weekly"]
    pv, rc, prod = t["fact_supply_plan_versions"], t["fact_supply_receipts"], t["dim_products"]
    a = ob[(ob.status == "ACTIVE") & (ob.target_week < H)].groupby(["product_id", "delivery_region", "target_week"]).qty_kg.sum()
    b = fd.set_index(["product_id", "delivery_region", "week_index"]).requested_qty_kg
    b.index.names = a.index.names
    d = pd.concat([a, b], axis=1).fillna(0)
    out.append(_chk("order_book_equals_weekly_demand", np.allclose(d.iloc[:, 0], d.iloc[:, 1], atol=1e-3),
                    f"max diff {np.abs(d.iloc[:, 0] - d.iloc[:, 1]).max():.4f}"))
    out.append(_chk("fulfilled_le_requested", (fd.fulfilled_qty_kg <= fd.requested_qty_kg + 1e-6).all()))
    bal = inv.opening_on_hand_kg + inv.receipts_kg - inv.sold_kg - inv.spoilage_kg - inv.closing_on_hand_kg
    out.append(_chk("inventory_flow_balance", np.abs(bal).max() < 0.01, f"max residual {np.abs(bal).max():.4f}"))
    out.append(_chk("inventory_non_negative", (inv[[c for c in inv.columns if c.endswith("_kg")]] >= -1e-6).all().all()))
    sold = inv.groupby(["product_id", "week_index"]).sold_kg.sum()
    ful = fd.groupby(["product_id", "week_index"]).fulfilled_qty_kg.sum()
    j = pd.concat([sold, ful], axis=1).fillna(0)
    out.append(_chk("sold_equals_fulfilled", np.allclose(j.iloc[:, 0], j.iloc[:, 1], atol=0.05)))
    moq = prod.set_index("product_id").minimum_order_quantity
    per_order = ob.qty_kg / ob.n_orders
    out.append(_chk("order_size_ge_moq", (per_order + 1e-9 >= ob.product_id.map(moq)).all()))
    out.append(_chk("only_kg_products_in_facts",
                    set(fd.product_id) <= set(prod.query("in_forecast_scope & sale_unit == 'KG'").product_id)))
    out.append(_chk("knowledge_time_le_last_week",
                    (ob.created_week <= H - 1).all() and (pv.created_week <= H - 1).all()
                    and (rc.receipt_week <= H - 1).all() and (fd.week_index <= H - 1).all()
                    and (ob.cancelled_week.dropna() <= H - 1).all()))
    out.append(_chk("order_created_le_target", (ob.created_week <= ob.target_week).all()))
    first = pv.groupby("plan_id").created_week.min()
    r = rc.dropna(subset=["plan_id"])
    out.append(_chk("receipt_after_plan_creation", (r.receipt_week.to_numpy() >= r.plan_id.astype(int).map(first).to_numpy()).all()))
    out.append(_chk("plan_versions_monotonic_time",
                    (pv.sort_values(["plan_id", "version"]).groupby("plan_id").created_week.diff().dropna() >= 0).all()))
    return out


def check_no_feature_leakage(panel, cfg, origin: int) -> dict:
    """Thay đổi mọi dữ liệu tuần >= T; đặc trưng tại mốc T phải giữ nguyên."""
    base = build_features(panel, [origin], cfg)
    p2 = copy.deepcopy(panel)
    rng = np.random.default_rng(0)
    p2.Y[:, origin:] = rng.uniform(0, 1e6, p2.Y[:, origin:].shape)
    p2.REJ[:, origin:] = rng.uniform(0, 1e5, p2.REJ[:, origin:].shape)
    p2.PRICE[:, origin:] *= 3
    p2.VC_INV[:, origin:] *= 7
    p2.VC_STOCKOUT[:, origin:] = ~p2.VC_STOCKOUT[:, origin:]
    p2.C[:, origin + 1:, :] *= 5  # cam kết tại các mốc sau T
    pert = build_features(p2, [origin], cfg)
    a, b = base[FEATURES].reset_index(drop=True), pert[FEATURES].reset_index(drop=True)
    same = all(a[c].equals(b[c]) or np.allclose(a[c].astype(float), b[c].astype(float), equal_nan=True)
               if c not in ("category_slug", "delivery_region", "warehouse_province", "business_type") else a[c].equals(b[c])
               for c in FEATURES)
    return _chk(f"features_unchanged_when_future_perturbed_T{origin}", same)


def check_splits(train1, val, train2, test, train3, cfg) -> list[dict]:
    s = cfg["split"]
    return [
        _chk("stage1_train_targets_before_validation", train1.target_week.max() < s["train_target_end"],
             f"max target {train1.target_week.max()}"),
        _chk("validation_targets_before_test", val.target_week.max() < min(s["test_origins"]),
             f"max val target {val.target_week.max()}"),
        _chk("stage2_train_targets_before_first_test_origin", train2.target_week.max() < min(s["test_origins"]),
             f"max target {train2.target_week.max()}"),
        _chk("test_targets_observed", test.y.notna().all() and test.target_week.max() < cfg["calendar"]["n_history_weeks"]),
        _chk("final_train_targets_le_last_week", train3.target_week.max() <= cfg["calendar"]["n_history_weeks"] - 1),
    ]


def check_forecasts(df: pd.DataFrame, name: str, allow_nan_mask=None) -> list[dict]:
    q = df[["p10", "p50", "p90"]]
    m = np.ones(len(df), bool) if allow_nan_mask is None else ~allow_nan_mask
    qq = q[m]
    return [
        _chk(f"{name}_no_nan", qq.notna().all().all()),
        _chk(f"{name}_non_negative", (qq >= -1e-9).all().all()),
        _chk(f"{name}_quantile_order", ((qq.p10 <= qq.p50 + 1e-9) & (qq.p50 <= qq.p90 + 1e-9)).all()),
        _chk(f"{name}_horizons_1_4", set(df.h.unique()) <= {1, 2, 3, 4}),
    ]
