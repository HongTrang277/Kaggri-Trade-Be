"""Tổng hợp bảng sự kiện thành ma trận chuỗi thời gian và tái tạo trạng thái tại mốc dự báo.

Quy ước thời gian: mốc dự báo T là đầu tuần T; thông tin khả dụng là mọi sự kiện có tuần phát sinh <= T-1.
Tuần mục tiêu t = T + h - 1, h = 1..4, là TUẦN GIAO HÀNG DỰ KIẾN (target_week của đơn), không phải tuần tạo đơn.

Nhu cầu quan sát D(t) = tổng khối lượng Buyer yêu cầu giao trong tuần t (kể cả phần bị từ chối do thiếu hàng),
không gồm đơn đã hủy. Đây là nhu cầu quan sát được trên Kaggri, khác với lượng bán thành công.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass
class DemandPanel:
    series: pd.DataFrame            # một dòng / chuỗi (vendor, category, region)
    Y: np.ndarray                   # [n_series, H] nhu cầu quan sát (NaN trước khi chuỗi hoạt động)
    REJ: np.ndarray                 # [n_series, H] khối lượng bị từ chối
    C: np.ndarray                   # [n_series, H+1, 4] nhu cầu đã cam kết tại mốc T cho h=1..4
    PRICE: np.ndarray               # [n_series, H] giá niêm yết trung bình (VND/kg) đã biết ở tuần đó
    VC_INV: np.ndarray              # [n_vc, H] tồn kho cuối tuần của Vendor x nhóm
    VC_STOCKOUT: np.ndarray         # [n_vc, H] có sản phẩm bị từ chối đơn
    vc: pd.DataFrame                # bảng Vendor x nhóm
    H: int
    calendar: pd.DataFrame
    meta: dict = field(default_factory=dict)


def _series_table(tables: dict) -> tuple[pd.DataFrame, pd.DataFrame]:
    sa = tables["vendor_service_areas"].copy()
    prod = tables["dim_products"].query("in_forecast_scope")
    ven = tables["dim_vendors"]
    vc = (prod.groupby(["vendor_id", "category_slug"])
              .agg(n_products=("product_id", "size"),
                   moq_min_kg=("minimum_order_quantity", "min")).reset_index())
    vc = vc.merge(ven[["vendor_id", "source_vendor_id", "display_name", "business_type", "warehouse_province",
                       "home_region", "onboard_week"]], on="vendor_id")
    vc = vc.sort_values(["source_vendor_id", "category_slug"]).reset_index(drop=True)
    vc["vc_id"] = np.arange(len(vc))
    s = sa.merge(vc, on=["vendor_id", "category_slug"])
    s = s.sort_values(["source_vendor_id", "category_slug", "delivery_region"]).reset_index(drop=True)
    s["series_id"] = np.arange(len(s))
    s["start_week"] = s.valid_from_week.clip(lower=0)
    return s, vc


def committed_matrix(ob: pd.DataFrame, key: np.ndarray, n: int, H: int) -> np.ndarray:
    """C[k, T, h-1] = khối lượng đơn tạo ở tuần <= T-1, giao tuần T+h-1, chưa bị hủy tính đến T-1."""
    C = np.zeros((n, H + 1, 4))
    created = ob.created_week.to_numpy()
    target = ob.target_week.to_numpy()
    cancel = pd.to_numeric(ob.cancelled_week.astype("Float64"), errors="coerce").fillna(np.inf).to_numpy(float)
    qty = ob.qty_kg.to_numpy()
    for h in range(1, 5):
        T = target - h + 1
        ok = (created <= T - 1) & (cancel >= T) & (T >= 0) & (T <= H)
        np.add.at(C, (key[ok], T[ok], np.full(ok.sum(), h - 1)), qty[ok])
    return C


def build_demand_panel(tables: dict, H: int) -> DemandPanel:
    series, vc = _series_table(tables)
    n = len(series)
    key_cols = ["vendor_id", "category_slug", "delivery_region"]
    sidx = series.set_index(key_cols).series_id

    ob = tables["fact_order_book"]
    ob_key = sidx.reindex(pd.MultiIndex.from_frame(ob[key_cols])).to_numpy()
    assert not np.isnan(ob_key).any(), "Đơn hàng thuộc chuỗi ngoài phạm vi phục vụ"
    ob_key = ob_key.astype(int)

    Y = np.zeros((n, H))
    act = ob.status.eq("ACTIVE").to_numpy() & (ob.target_week.to_numpy() < H)
    np.add.at(Y, (ob_key[act], ob.target_week.to_numpy()[act]), ob.qty_kg.to_numpy()[act])
    weeks = np.arange(H)
    Y[weeks[None, :] < series.start_week.to_numpy()[:, None]] = np.nan

    fd = tables["fact_demand_weekly"]
    fk = sidx.reindex(pd.MultiIndex.from_frame(fd[key_cols])).to_numpy().astype(int)
    REJ = np.zeros((n, H))
    np.add.at(REJ, (fk, fd.week_index.to_numpy()), fd.rejected_qty_kg.to_numpy())

    C = committed_matrix(ob, ob_key, n, H)

    # giá niêm yết đã biết tại từng tuần (forward-fill theo effective_week, chỉ bản ghi created_week <= tuần đó)
    prod = tables["dim_products"].query("in_forecast_scope").reset_index(drop=True)
    pidx = {p: i for i, p in enumerate(prod.product_id)}
    ph = tables["fact_price_history"].copy()
    ph["known_week"] = np.maximum(ph.effective_week, ph.created_week)
    P = np.full((len(prod), H), np.nan)
    for pid, g in ph.sort_values("effective_week").groupby("product_id"):
        i = pidx[pid]
        for _, r in g.iterrows():
            if r.known_week < H:
                P[i, int(r.known_week):] = r.unit_price_vnd
    vc_key = vc.set_index(["vendor_id", "category_slug"]).vc_id
    prod_vc = vc_key.reindex(pd.MultiIndex.from_frame(prod[["vendor_id", "category_slug"]])).to_numpy().astype(int)
    VC_PRICE = np.full((len(vc), H), np.nan)
    for k in range(len(vc)):
        rows = P[prod_vc == k]
        with np.errstate(all="ignore"):
            VC_PRICE[k] = np.nanmean(rows, axis=0) if len(rows) else np.nan
    series_vc = vc_key.reindex(pd.MultiIndex.from_frame(series[["vendor_id", "category_slug"]])).to_numpy()
    series["vc_id"] = series_vc.astype(int)
    PRICE = VC_PRICE[series.vc_id.to_numpy()]

    inv = tables["fact_inventory_weekly"]
    ik = vc_key.reindex(pd.MultiIndex.from_frame(inv[["vendor_id", "category_slug"]])).to_numpy().astype(int)
    VC_INV = np.zeros((len(vc), H))
    np.add.at(VC_INV, (ik, inv.week_index.to_numpy()), inv.closing_on_hand_kg.to_numpy())
    rej_vc = np.zeros((len(vc), H))
    np.add.at(rej_vc, series.vc_id.to_numpy(), REJ)
    VC_STOCKOUT = rej_vc > 1e-6

    cal = tables["dim_calendar"].set_index("week_index")
    return DemandPanel(series=series, Y=Y, REJ=REJ, C=C, PRICE=PRICE, VC_INV=VC_INV, VC_STOCKOUT=VC_STOCKOUT,
                       vc=vc, H=H, calendar=cal, meta=dict(vc_price=VC_PRICE))
