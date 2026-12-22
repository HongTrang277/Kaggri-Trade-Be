"""Dự báo nhu cầu: LightGBM Quantile Regression toàn cục (P10/P50/P90) + baseline MA(4), Seasonal Naive.

- 3 mô hình (một mô hình / phân vị), mỗi mô hình phục vụ cả 4 tầm dự báo qua đặc trưng ``h``.
- Biến mục tiêu: nhu cầu bổ sung chuẩn hóa r = (D - C)/s. Dự báo tổng = C + s*q (phân vị bất biến khi
  nhân với hằng số dương và cộng hằng số đã biết C).
- Early stopping trên validation theo thời gian; tập test không tham gia lựa chọn/hiệu chỉnh.
- Hiệu chỉnh khoảng P10-P90 bằng Conformalized Quantile Regression (CQR) trên validation, theo
  (tầm dự báo, nhóm lịch sử); điều chỉnh đối xứng hai biên, P50 giữ nguyên.
"""
from __future__ import annotations

import warnings

import lightgbm as lgb
import numpy as np
import pandas as pd

from .demand_features import CAT_FEATURES, FEATURES, to_lgb_frame

QS = (0.1, 0.5, 0.9)


def _params(cfg: dict, alpha: float, seed: int) -> dict:
    d = cfg["demand"]
    return dict(objective="quantile", alpha=alpha, metric="quantile", learning_rate=d["learning_rate"],
                num_leaves=d["num_leaves"], min_data_in_leaf=d["min_data_in_leaf"],
                feature_fraction=d["feature_fraction"], bagging_fraction=d["bagging_fraction"],
                bagging_freq=d["bagging_freq"], lambda_l2=d["lambda_l2"], num_threads=d["num_threads"],
                seed=seed, deterministic=True, force_col_wise=True, verbose=-1)


def categories_of(df: pd.DataFrame) -> dict[str, list]:
    return {c: sorted(df[c].dropna().unique().tolist()) for c in CAT_FEATURES}


def trainable(df: pd.DataFrame) -> pd.DataFrame:
    return df[(df.history_status != "INSUFFICIENT_HISTORY") & df.y.notna()]


def fit_with_early_stopping(train: pd.DataFrame, val: pd.DataFrame, cfg: dict, cats: dict) -> tuple[dict, dict]:
    models, best = {}, {}
    Xtr, Xva = to_lgb_frame(train, cats), to_lgb_frame(val, cats)
    for q in QS:
        dtr = lgb.Dataset(Xtr, train.resid_n, categorical_feature=CAT_FEATURES, free_raw_data=False)
        dva = lgb.Dataset(Xva, val.resid_n, reference=dtr, categorical_feature=CAT_FEATURES)
        m = lgb.train(_params(cfg, q, cfg["run"]["seed"]), dtr, num_boost_round=cfg["demand"]["max_boost_round"],
                      valid_sets=[dva], callbacks=[lgb.early_stopping(cfg["demand"]["early_stopping_rounds"],
                                                                      verbose=False)])
        models[q], best[q] = m, int(m.best_iteration or m.current_iteration())
    return models, best


def fit_fixed(train: pd.DataFrame, cfg: dict, cats: dict, rounds: dict) -> dict:
    X = to_lgb_frame(train, cats)
    out = {}
    for q in QS:
        d = lgb.Dataset(X, train.resid_n, categorical_feature=CAT_FEATURES)
        out[q] = lgb.train(_params(cfg, q, cfg["run"]["seed"]), d, num_boost_round=rounds[q])
    return out


def predict(models: dict, df: pd.DataFrame, cats: dict, rounds: dict | None = None) -> pd.DataFrame:
    X = to_lgb_frame(df, cats)
    raw = np.column_stack([models[q].predict(X, num_iteration=(rounds or {}).get(q)) for q in QS])
    raw = np.sort(raw, axis=1)  # bảo đảm P10 <= P50 <= P90 (sắp xếp lại nếu mô hình bị "giao nhau")
    tot = df.committed.to_numpy()[:, None] + df.scale.to_numpy()[:, None] * raw
    tot = np.maximum(tot, 0.0)
    return pd.DataFrame({"p10": tot[:, 0], "p50": tot[:, 1], "p90": tot[:, 2]}, index=df.index)


def hist_group(df: pd.DataFrame) -> pd.Series:
    return np.where(df.history_status == "OK", "OK", "LOW")


def conformal_fit(val: pd.DataFrame, pred: pd.DataFrame, target_cov: float = 0.8, min_n: int = 30) -> dict:
    """Trả về độ điều chỉnh (đã chuẩn hóa theo scale) cho từng (h, nhóm lịch sử)."""
    y, s = val.y.to_numpy(), val.scale.to_numpy()
    E = np.maximum(pred.p10.to_numpy() - y, y - pred.p90.to_numpy()) / s
    g = pd.DataFrame({"h": val.h.to_numpy(), "grp": hist_group(val), "E": E})
    out = {}
    for h in range(1, 5):
        e_all = g.E[g.h == h].to_numpy()
        for grp in ("OK", "LOW"):
            e = g.E[(g.h == h) & (g.grp == grp)].to_numpy()
            e = e if len(e) >= min_n else e_all
            n = len(e)
            lvl = min(1.0, np.ceil((n + 1) * target_cov) / n)
            out[f"{h}|{grp}"] = dict(adj=float(np.quantile(e, lvl, method="higher")), n=int(n))
    return out


def conformal_apply(df: pd.DataFrame, pred: pd.DataFrame, calib: dict) -> pd.DataFrame:
    adj = np.array([calib[f"{h}|{g}"]["adj"] for h, g in zip(df.h, hist_group(df))]) * df.scale.to_numpy()
    out = pred.copy()
    out["p10"] = np.maximum(pred.p10 - adj, 0.0)
    out["p90"] = np.maximum(pred.p90 + adj, out.p50)
    out["p10"] = np.minimum(out.p10, out.p50)
    return out


# ----------------------------------------------------------------------------- baseline
def baseline_points(panel, df: pd.DataFrame) -> pd.DataFrame:
    """MA(4) và Seasonal Naive (t-52; nếu thiếu lịch sử năm trước thì dùng MA(4)). Chỉ dùng dữ liệu <= T-1."""
    Y = panel.Y
    sid, T, t = df.series_id.to_numpy(), df.origin.to_numpy(), df.target_week.to_numpy()
    stack = np.column_stack([np.where(T - k >= 0, Y[sid, np.clip(T - k, 0, None)], np.nan) for k in range(1, 5)])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=RuntimeWarning)
        ma = np.nan_to_num(np.nanmean(stack, axis=1), nan=0.0)
    sn_col = t - 52
    sn = np.where(sn_col >= 0, Y[sid, np.clip(sn_col, 0, None)], np.nan)
    sn = np.where(np.isnan(sn), ma, sn)
    return pd.DataFrame({"MA4": ma, "SeasonalNaive": sn}, index=df.index)


def baseline_interval_fit(val: pd.DataFrame, points: pd.DataFrame) -> dict:
    """Phân vị thực nghiệm của sai số chuẩn hóa trên validation, theo phương pháp và tầm dự báo."""
    out = {}
    for m in points.columns:
        r = (val.y.to_numpy() - points[m].to_numpy()) / val.scale.to_numpy()
        for h in range(1, 5):
            rr = r[val.h.to_numpy() == h]
            out[f"{m}|{h}"] = (float(np.quantile(rr, 0.1)), float(np.quantile(rr, 0.9)))
    return out


def baseline_quantiles(df: pd.DataFrame, points: pd.DataFrame, qfit: dict) -> dict[str, pd.DataFrame]:
    res = {}
    for m in points.columns:
        lo = np.array([qfit[f"{m}|{h}"][0] for h in df.h])
        hi = np.array([qfit[f"{m}|{h}"][1] for h in df.h])
        p50 = points[m].to_numpy()
        s = df.scale.to_numpy()
        res[m] = pd.DataFrame({"p10": np.clip(np.minimum(p50 + lo * s, p50), 0, None), "p50": p50,
                               "p90": np.maximum(p50 + hi * s, p50)}, index=df.index)
    return res

