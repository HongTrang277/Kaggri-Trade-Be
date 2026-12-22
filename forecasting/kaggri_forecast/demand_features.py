"""Đặc trưng cho mô hình nhu cầu toàn cục, tính tại mốc dự báo T chỉ từ dữ liệu tuần <= T-1.

Mỗi dòng = (chuỗi, mốc T, tầm h). Biến mục tiêu của LightGBM là phần nhu cầu BỔ SUNG đã chuẩn hóa:
    r = (D(t) - C_T(t)) / s_T
trong đó C_T(t) là nhu cầu đã cam kết tại T cho tuần t, s_T là thang đo chuỗi (trung bình 26 tuần gần nhất,
tối thiểu bằng MOQ). Dự báo tổng = C_T(t) + s_T * q_hat -> không tính trùng phần đã cam kết.
"""
from __future__ import annotations

import warnings

import numpy as np
import pandas as pd

from .panel import DemandPanel

CAT_FEATURES = ["category_slug", "delivery_region", "warehouse_province", "business_type"]
NUM_FEATURES = [
    "h", "lag1", "lag2", "lag3", "lag4", "rm4", "rm8", "rm13", "rm26", "rstd8", "zero13", "trend4_13",
    "ly_t", "ly_mean3", "ly_season", "committed_n", "committed_share_ly",
    "price_rel26", "price_chg4", "price_rel_cat", "inv_cover", "stockout4", "rej_share4",
    "week_of_year", "month", "weeks_to_tet", "is_tet_week", "is_pre_tet", "is_holiday_week",
    "mkt_mom", "mkt_ly_season", "log_scale", "hist_weeks", "n_products", "is_home_region",
]
FEATURES = NUM_FEATURES + CAT_FEATURES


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


def build_features(panel: DemandPanel, origins: list[int], cfg: dict) -> pd.DataFrame:
    H = panel.H
    s = panel.series
    Y, C = panel.Y, panel.C
    start = s.start_week.to_numpy()
    moq = s.moq_min_kg.to_numpy()
    vc = s.vc_id.to_numpy()
    cal = panel.calendar
    min_h, low_h = cfg["demand"]["min_history_weeks"], cfg["demand"]["low_history_weeks"]

    # chỉ số thị trường (nhóm x khu vực) - tổng các chuỗi, dùng cho Vendor mới/ít dữ liệu
    grp = (s.category_slug + "|" + s.delivery_region).to_numpy()
    groups, ginv = np.unique(grp, return_inverse=True)
    M = np.zeros((len(groups), H))
    np.add.at(M, ginv, np.nan_to_num(Y))
    # tổng nhu cầu Vendor x nhóm (mọi khu vực) để chuẩn hóa tồn kho
    VCY = np.zeros((panel.VC_INV.shape[0], H))
    np.add.at(VCY, vc, np.nan_to_num(Y))
    cat_price = pd.DataFrame(panel.meta["vc_price"]).assign(cat=panel.vc.category_slug.to_numpy())

    frames = []
    np_err = np.errstate(divide="ignore", invalid="ignore")
    np_err.__enter__()
    for T in origins:
        hist = np.clip(T - start, 0, None)
        active = hist >= 1
        if not active.any():
            continue
        rm26 = _win(Y, T - 26, T, np.nanmean)
        scale = np.maximum(np.nan_to_num(rm26, nan=0.0), moq)
        rm4, rm8, rm13 = (_win(Y, T - k, T, np.nanmean) for k in (4, 8, 13))
        rstd8 = _win(Y, T - 8, T, np.nanstd)
        zero13 = _win(np.where(np.isnan(Y), np.nan, (Y == 0).astype(float)), T - 13, T, np.nanmean)
        lags = [_col(Y, T - k) for k in (1, 2, 3, 4)]
        pr = panel.PRICE
        p_last = _col(pr, T - 1)
        price_rel26 = np.log(p_last / _win(pr, T - 26, T, np.nanmean))
        price_chg4 = np.log(p_last / _col(pr, T - 5))
        cat_med = cat_price.groupby("cat")[T - 1].median() if T - 1 < H else cat_price.groupby("cat")[H - 1].median()
        price_rel_cat = np.log(p_last / s.category_slug.map(cat_med).to_numpy())
        vscale = np.maximum(_win(VCY, T - 26, T, np.nanmean)[vc], moq)
        inv_cover = _col(panel.VC_INV, T - 1)[vc] / vscale
        stockout4 = _win(panel.VC_STOCKOUT.astype(float), T - 4, T, np.nansum)[vc]
        rej4 = _win(panel.REJ, T - 4, T, np.nansum)
        req4 = _win(np.nan_to_num(Y), T - 4, T, np.nansum)
        rej_share4 = np.divide(rej4, req4, out=np.zeros_like(rej4), where=req4 > 0)
        m4 = _win(M, T - 4, T, np.nanmean)
        m26 = _win(M, T - 26, T, np.nanmean)
        mkt_mom = np.divide(m4, m26, out=np.ones_like(m4), where=m26 > 0)[ginv]
        m_base_ly = _win(M, T - 78, T - 52, np.nanmean)
        own_base_ly = _win(Y, T - 78, T - 52, np.nanmean)

        for h in range(1, 5):
            t = T + h - 1
            com = C[:, T, h - 1] if T <= H else np.zeros(len(s))
            ly_t = _col(Y, t - 52)
            ly_mean3 = _win(Y, t - 53, t - 50, np.nanmean)
            ly_season = ly_mean3 / own_base_ly
            mkt_ly = _win(M, t - 53, t - 50, np.nanmean)
            mkt_ly_season = np.divide(mkt_ly, m_base_ly, out=np.full_like(mkt_ly, np.nan), where=m_base_ly > 0)[ginv]
            # tỷ trọng đã cam kết cùng kỳ năm trước (tại mốc T-52, tầm h) -> biết được ở T
            if T - 52 >= 0 and t - 52 < H:
                c_ly = C[:, T - 52, h - 1]
                d_ly = _col(Y, t - 52)
                committed_share_ly = np.divide(c_ly, d_ly, out=np.full_like(c_ly, np.nan),
                                               where=np.nan_to_num(d_ly) > 0)
            else:
                committed_share_ly = np.full(len(s), np.nan)
            cr = cal.loc[t]
            y = _col(Y, t) if t < H else np.full(len(s), np.nan)
            df = pd.DataFrame({
                "series_id": s.series_id, "origin": T, "h": h, "target_week": t,
                "y": y, "committed": com, "scale": scale,
                "lag1": lags[0] / scale, "lag2": lags[1] / scale, "lag3": lags[2] / scale, "lag4": lags[3] / scale,
                "rm4": rm4 / scale, "rm8": rm8 / scale, "rm13": rm13 / scale, "rm26": rm26 / scale,
                "rstd8": rstd8 / scale, "zero13": zero13,
                "trend4_13": np.divide(rm4, rm13, out=np.full_like(rm4, np.nan), where=np.nan_to_num(rm13) > 0),
                "ly_t": ly_t / scale, "ly_mean3": ly_mean3 / scale, "ly_season": ly_season,
                "committed_n": com / scale, "committed_share_ly": committed_share_ly,
                "price_rel26": price_rel26, "price_chg4": price_chg4, "price_rel_cat": price_rel_cat,
                "inv_cover": inv_cover, "stockout4": stockout4, "rej_share4": rej_share4,
                "week_of_year": cr.week_of_year, "month": cr.month, "weeks_to_tet": cr.weeks_to_tet,
                "is_tet_week": cr.is_tet_week, "is_pre_tet": cr.is_pre_tet, "is_holiday_week": cr.is_holiday_week,
                "mkt_mom": mkt_mom, "mkt_ly_season": mkt_ly_season,
                "log_scale": np.log1p(scale), "hist_weeks": np.minimum(hist, 156), "n_products": s.n_products,
                "is_home_region": s.is_home_region.astype(int),
                "category_slug": s.category_slug, "delivery_region": s.delivery_region,
                "warehouse_province": s.warehouse_province, "business_type": s.business_type,
            })
            df["history_status"] = np.select([hist < min_h, hist < low_h], ["INSUFFICIENT_HISTORY", "LOW_HISTORY"],
                                             "OK")
            frames.append(df[active])
    np_err.__exit__(None, None, None)
    out = pd.concat(frames, ignore_index=True)
    out = out.replace([np.inf, -np.inf], np.nan)
    out["resid_n"] = (out.y - out.committed) / out.scale
    return out


def to_lgb_frame(df: pd.DataFrame, categories: dict[str, list]) -> pd.DataFrame:
    X = df[FEATURES].copy()
    for c in CAT_FEATURES:
        X[c] = pd.Categorical(X[c], categories=categories[c])
    return X
