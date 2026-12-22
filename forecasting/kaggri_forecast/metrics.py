"""Chỉ số đánh giá dự báo điểm và dự báo phân vị."""
from __future__ import annotations

import numpy as np
import pandas as pd

QUANTILES = (0.1, 0.5, 0.9)


def pinball(y, q, alpha):
    d = y - q
    return np.maximum(alpha * d, (alpha - 1) * d)


def score_frame(df: pd.DataFrame, y="y", p10="p10", p50="p50", p90="p90") -> dict:
    """Tính chỉ số trên một tập mẫu. WAPE = sum|e|/sum|y|; nếu sum|y| = 0 thì trả về None (không xác định)."""
    yy = df[y].to_numpy(float)
    q10, q50, q90 = (df[c].to_numpy(float) for c in (p10, p50, p90))
    e = yy - q50
    denom = np.abs(yy).sum()
    pb = {a: pinball(yy, q, a).mean() for a, q in zip(QUANTILES, (q10, q50, q90))}
    return dict(
        n=int(len(yy)),
        actual_sum=float(yy.sum()),
        MAE=float(np.abs(e).mean()),
        RMSE=float(np.sqrt((e ** 2).mean())),
        WAPE=float(np.abs(e).sum() / denom) if denom > 0 else None,
        Bias_pct=float(-e.sum() / denom) if denom > 0 else None,
        Pinball_mean=float(np.mean(list(pb.values()))),
        Pinball_P10=float(pb[0.1]), Pinball_P50=float(pb[0.5]), Pinball_P90=float(pb[0.9]),
        Coverage_P10_P90=float(((yy >= q10) & (yy <= q90)).mean()),
        Mean_Interval_Width=float((q90 - q10).mean()),
    )


def grouped_scores(df: pd.DataFrame, by: list[str] | None, method_col="method") -> pd.DataFrame:
    keys = [method_col] + (by or [])
    rows = []
    for k, g in df.groupby(keys, observed=True):
        k = k if isinstance(k, tuple) else (k,)
        rows.append({**dict(zip(keys, k)), **score_frame(g)})
    return pd.DataFrame(rows)
