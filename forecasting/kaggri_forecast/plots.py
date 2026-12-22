"""Hai biểu đồ thực nghiệm (PNG 300 DPI, tiếng Việt, nền trắng)."""
from __future__ import annotations

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from .domain import week_start  # noqa: E402

INK, INK2, GRID = "#191919", "#666666", "#e6e6e6"
TEST, FUT, PLAN = "#257de0", "#f47230", "#bdbdbd"

plt.rcParams.update({
    "font.family": ["DejaVu Sans", "Arial"], "font.size": 9.5, "axes.edgecolor": INK2, "axes.labelcolor": INK,
    "xtick.color": INK2, "ytick.color": INK2, "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.6, "figure.facecolor": "white",
    "axes.facecolor": "white", "legend.frameon": False,
})


def _fmt(ax):
    ax.yaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda v, _: f"{v:,.0f}".replace(",", ".")))
    ax.xaxis.set_major_locator(mdates.MonthLocator(bymonth=[1, 3, 5, 7, 9, 11]))
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%m/%Y"))
    ax.set_xlabel("Tuần (ngày bắt đầu tuần, thứ Hai)")
    ax.set_ylabel("Khối lượng (kg/tuần)")


def _phases(ax, test_start, origin, ytop):
    ax.axvline(week_start(test_start), color=INK2, lw=0.9, ls="--")
    ax.axvline(week_start(origin), color=INK, lw=1.1, ls="-")
    ax.text(week_start(test_start), ytop, "  Bắt đầu kiểm thử", color=INK2, fontsize=8, va="top")
    ax.text(week_start(origin), ytop, "  Mốc dự báo\n  30/11/2026", color=INK, fontsize=8, va="top")


def demand_chart(path, title, hist: pd.DataFrame, test: pd.DataFrame, fut: pd.DataFrame, test_start, origin):
    """hist: week_index,y | test: target_week,y,p10,p50,p90 (h=1) | fut: target_week,p10,p50,p90,committed."""
    fig, ax = plt.subplots(figsize=(8.6, 4.4), dpi=300)
    x = week_start(hist.week_index.to_numpy())
    ax.plot(x, hist.y, color=INK, lw=1.6, marker="o", ms=2.8, label="Nhu cầu quan sát (mô phỏng)")
    xt = week_start(test.target_week.to_numpy())
    ax.fill_between(xt, test.p10, test.p90, color=TEST, alpha=0.18, lw=0, label="Khoảng P10–P90, kiểm thử (h = 1)")
    ax.plot(xt, test.p50, color=TEST, lw=2, label="Dự báo P50, kiểm thử (h = 1 tuần)")
    xf = week_start(fut.target_week.to_numpy())
    ax.fill_between(xf, fut.p10, fut.p90, color=FUT, alpha=0.22, lw=0, label="Khoảng P10–P90, 4 tuần tới")
    ax.plot(xf, fut.p50, color=FUT, lw=2, marker="o", ms=4, label="Dự báo P50, 4 tuần tới (h = 1…4)")
    ax.scatter(xf, fut.committed, marker="_", s=120, color=INK, lw=1.8, zorder=5,
               label="Nhu cầu đã cam kết tại mốc dự báo")
    ytop = max(hist.y.max(), test.p90.max(), fut.p90.max()) * 1.12
    ax.set_ylim(0, ytop * 1.02)
    _phases(ax, test_start, origin, ytop)
    _fmt(ax)
    ax.set_title(title, loc="left", fontsize=10.5, color=INK, fontweight="bold")
    ax.legend(loc="upper left", bbox_to_anchor=(0, -0.17), ncol=2, fontsize=8)
    fig.text(0.01, 0.005, "Dữ liệu quan sát là dữ liệu MÔ PHỎNG theo cấu trúc Kaggri.\nMô hình: LightGBM Quantile toàn cục, "
             "khoảng đã hiệu chỉnh conformal trên tập validation.", fontsize=7, color=INK2)
    fig.tight_layout(rect=(0, 0.05, 1, 1))
    fig.savefig(path, dpi=300, facecolor="white")
    plt.close(fig)


def supply_chart(path, title, hist: pd.DataFrame, test: pd.DataFrame, fut: pd.DataFrame, test_start, origin):
    """hist: week_index,y,planned | test: target_week,y,p10,p50,p90 | fut: target_week,p10,p50,p90,declared."""
    fig, ax = plt.subplots(figsize=(8.6, 4.4), dpi=300)
    x = week_start(hist.week_index.to_numpy())
    ax.bar(x, hist.planned, width=5, color=PLAN, label="Sản lượng theo kế hoạch cung ứng (tuần kế hoạch)")
    xf = week_start(fut.target_week.to_numpy())
    ax.bar(xf, fut.declared, width=5, color=PLAN, hatch="////", edgecolor="white", lw=0,
           label="Kế hoạch đã khai báo cho 4 tuần tới")
    ax.plot(x, hist.y, color=INK, lw=1.6, marker="o", ms=2.8, label="Sản lượng cung ứng quan sát (mô phỏng)")
    xt = week_start(test.target_week.to_numpy())
    ax.fill_between(xt, test.p10, test.p90, color=TEST, alpha=0.18, lw=0, label="Khoảng P10–P90, kiểm thử (h = 1)")
    ax.plot(xt, test.p50, color=TEST, lw=2, label="Dự báo P50, kiểm thử (h = 1 tuần)")
    ax.fill_between(xf, fut.p10, fut.p90, color=FUT, alpha=0.22, lw=0, label="Khoảng P10–P90, 4 tuần tới")
    ax.plot(xf, fut.p50, color=FUT, lw=2, marker="o", ms=4, label="Dự báo P50, 4 tuần tới (h = 1…4)")
    ytop = max(hist.y.max(), hist.planned.max(), test.p90.max(), fut.p90.max(), fut.declared.max()) * 1.12
    ax.set_ylim(0, ytop * 1.02)
    _phases(ax, test_start, origin, ytop)
    _fmt(ax)
    ax.set_title(title, loc="left", fontsize=10.5, color=INK, fontweight="bold")
    ax.legend(loc="upper left", bbox_to_anchor=(0, -0.17), ncol=2, fontsize=8)
    fig.text(0.01, 0.005, "Dữ liệu quan sát là dữ liệu MÔ PHỎNG theo cấu trúc Kaggri.\nMô hình: kế hoạch cung ứng + "
             "Empirical Bayes + Monte Carlo, khoảng đã hiệu chỉnh conformal trên tập validation.", fontsize=7, color=INK2)
    fig.tight_layout(rect=(0, 0.05, 1, 1))
    fig.savefig(path, dpi=300, facecolor="white")
    plt.close(fig)
