"""Pipeline đầu-cuối: sinh dữ liệu -> panel -> huấn luyện/đánh giá -> dự báo 4 tuần -> cân đối -> tổng hợp."""
from __future__ import annotations

import json
import platform
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import lightgbm
import matplotlib
import numpy as np
import pandas as pd
import scipy

from . import MODEL_VERSION
from . import demand_model as dm
from . import supply_model as sm
from .aggregate import demand_aggregates, marketplace_balance, supply_aggregates
from .balance import vendor_balance
from .catalog import load_catalog
from .config import FORECAST_ROOT
from .data_io import load_tables, save_tables
from .demand_features import FEATURES, build_features
from .domain import CATEGORY_NAMES, REGION_NAMES, week_start
from .metrics import grouped_scores, score_frame
from .panel import build_demand_panel
from .plots import demand_chart, supply_chart
from .simulate import simulate
from .validation import check_data, check_forecasts, check_no_feature_leakage, check_splits


class Timer:
    def __init__(self):
        self.t: dict[str, float] = {}

    def run(self, name, fn, *a, **k):
        s = time.perf_counter()
        r = fn(*a, **k)
        self.t[name] = round(self.t.get(name, 0.0) + time.perf_counter() - s, 4)
        return r


def _git(path: Path) -> dict:
    def g(*args):
        try:
            return subprocess.run(["git", "-c", f"safe.directory={path.as_posix()}", "-C", str(path), *args],
                                  capture_output=True, text=True, timeout=20).stdout.strip()
        except Exception:  # noqa: BLE001
            return None
    return dict(path=str(path), branch=g("rev-parse", "--abbrev-ref", "HEAD"), commit=g("rev-parse", "HEAD"))


def _supply_receipts_matrix(tables, vc, H):
    rc = tables["fact_supply_receipts"]
    key = vc.set_index(["vendor_id", "category_slug"]).vc_id
    k = key.reindex(pd.MultiIndex.from_frame(rc[["vendor_id", "category_slug"]])).to_numpy().astype(int)
    R = np.zeros((len(vc), H))
    np.add.at(R, (k, rc.receipt_week.to_numpy()), rc.qty_kg.to_numpy())
    return R


def _supply_run(tables, vc, origins, cfg, R, H, rng, keep_sims=False):
    pv, rc = tables["fact_supply_plan_versions"], tables["fact_supply_receipts"]
    rows, sims_all, t_est, t_mc = [], {}, 0.0, 0.0
    for T in origins:
        s = time.perf_counter()
        est = sm.estimate(pv, rc, vc, T, cfg)
        t_est += time.perf_counter() - s
        s = time.perf_counter()
        f, sims = sm.forecast(pv, rc, vc, T, cfg, est, rng)
        t_mc += time.perf_counter() - s
        f = f[f.hist_weeks > 0].copy()
        lo = max(0, T - 26)
        f["scale"] = np.maximum(R[f.vc_id, lo:T].mean(axis=1) if T > 0 else 0, 10.0)
        f["y"] = np.where(f.target_week < H, R[f.vc_id, np.minimum(f.target_week, H - 1)], np.nan)
        rows.append(f)
        if keep_sims:
            sims_all[T] = (sims, est)
    return pd.concat(rows, ignore_index=True), sims_all, t_est, t_mc


def _with_meta(df, panel, level="series"):
    if level == "series":
        m = panel.series[["series_id", "vc_id", "vendor_id", "source_vendor_id", "display_name", "category_slug",
                          "delivery_region", "business_type", "warehouse_province", "is_home_region"]]
        m = m[["series_id"] + [c for c in m.columns if c not in df.columns]]
        return df.merge(m, on="series_id", how="left")
    m = panel.vc[["vc_id", "vendor_id", "source_vendor_id", "display_name", "category_slug", "business_type",
                  "warehouse_province"]]
    m = m[["vc_id"] + [c for c in m.columns if c not in df.columns]]
    return df.merge(m, on="vc_id", how="left")


def _long(df, methods: dict[str, pd.DataFrame], cols) -> pd.DataFrame:
    parts = []
    for name, q in methods.items():
        parts.append(df[cols].join(q[["p10", "p50", "p90"]]).assign(method=name))
    return pd.concat(parts, ignore_index=True)


def _eval_tables(long: pd.DataFrame, by_sets: dict[str, list]) -> dict[str, pd.DataFrame]:
    return {k: grouped_scores(long, v) for k, v in by_sets.items()}


def run(cfg: dict, reuse_data: bool = False) -> dict:
    tm = Timer()
    out = Path(cfg["run"]["output_dir"])
    for sub in ("forecasts", "evaluation", "models", "figures"):
        (out / sub).mkdir(parents=True, exist_ok=True)
    H = cfg["calendar"]["n_history_weeks"]
    sp = cfg["split"]
    seed = cfg["run"]["seed"]
    run_id = f"{cfg['run']['mode']}-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}"

    # ------------------------------------------------------------------ 1. dữ liệu
    data_dir = Path(cfg["run"]["data_dir"])
    if reuse_data and (data_dir / "manifest.json").exists():
        tables = tm.run("data_load", load_tables, data_dir)
    else:
        catalog = tm.run("catalog_load", load_catalog, cfg["run"]["seed_data_dir"])
        tables = tm.run("data_simulation", simulate, cfg, catalog)
        manifest = tm.run("data_save", save_tables, tables, data_dir)
        tables = load_tables(data_dir)  # đọc lại để pipeline chạy trên đúng file đã lưu
    validation = check_data(tables, H)

    # ------------------------------------------------------------------ 2. panel + đặc trưng
    panel = tm.run("panel_build", build_demand_panel, tables, H)
    F = tm.run("feature_build", build_features, panel, list(range(1, H + 1)), cfg)
    cats = dm.categories_of(F)
    validation.append(check_no_feature_leakage(panel, cfg, sp["test_origins"][0]))

    # ------------------------------------------------------------------ 3. nhu cầu: huấn luyện & đánh giá
    tr1 = dm.trainable(F[F.target_week < sp["train_target_end"]])
    va = dm.trainable(F[F.origin.isin(sp["val_origin_list"])])
    m1, best = tm.run("demand_train_stage1_early_stopping", dm.fit_with_early_stopping, tr1, va, cfg, cats)
    pv1 = dm.predict(m1, va, cats)
    calib = dm.conformal_fit(va, pv1)
    bpts_va = dm.baseline_points(panel, va)
    bq = dm.baseline_interval_fit(va, bpts_va)

    tr2 = dm.trainable(F[F.target_week < min(sp["test_origins"])])
    m2 = tm.run("demand_train_stage2_eval_model", dm.fit_fixed, tr2, cfg, cats, best)
    te_all = F[F.origin.isin(sp["test_origins"]) & F.y.notna()]
    te = dm.trainable(te_all)
    s = time.perf_counter()
    pt_raw = dm.predict(m2, te, cats)
    t_inf_demand = time.perf_counter() - s
    pt = dm.conformal_apply(te, pt_raw, calib)
    btq = dm.baseline_quantiles(te, dm.baseline_points(panel, te), bq)
    dem_methods = {"LGBM_Quantile": pt, "LGBM_Quantile_uncalibrated": pt_raw,
                   "MA4": btq["MA4"], "SeasonalNaive": btq["SeasonalNaive"]}
    te_m = _with_meta(te.reset_index(drop=True), panel).set_index(te.index)
    cols = ["series_id", "origin", "h", "target_week", "y", "committed", "scale", "history_status", "vendor_id",
            "source_vendor_id", "category_slug", "delivery_region", "business_type"]
    dem_long = _long(te_m, dem_methods, cols)
    dem_long["history_group"] = np.where(dem_long.history_status == "OK", "OK (>=13 tuần)", "LOW (4-12 tuần)")
    dem_tables = _eval_tables(dem_long, {
        "overall": [], "by_horizon": ["h"], "by_category": ["category_slug"], "by_region": ["delivery_region"],
        "by_business_type": ["business_type"], "by_history_group": ["history_group"],
        "by_vendor": ["source_vendor_id"]})
    # cấp toàn sàn (theo nhóm hàng): so sánh tổng P50 với tổng thực tế (chỉ số điểm)
    agg = dem_long.groupby(["method", "origin", "h", "target_week", "category_slug"]).agg(
        y=("y", "sum"), p10=("p10", "sum"), p50=("p50", "sum"), p90=("p90", "sum")).reset_index()
    t_ = grouped_scores(agg, ["category_slug"])
    t_all = grouped_scores(agg, [])
    keep = ["method", "n", "actual_sum", "MAE", "RMSE", "WAPE", "Bias_pct"]
    dem_tables["marketplace_by_category"] = t_[["category_slug"] + keep]
    dem_tables["marketplace_overall"] = t_all[keep]
    n_insuff_test = int((te_all.history_status == "INSUFFICIENT_HISTORY").sum())

    # dự báo h=1 hằng tuần trên giai đoạn kiểm thử (chỉ để vẽ)
    plot_rows = dm.trainable(F[F.origin.isin(sp["plot_origin_list"]) & (F.h == 1)])
    plot_dem = plot_rows[["series_id", "target_week", "y"]].join(
        dm.conformal_apply(plot_rows, dm.predict(m2, plot_rows, cats), calib))

    # ------------------------------------------------------------------ 4. nhu cầu: mô hình cuối + dự báo tương lai
    tr3 = dm.trainable(F[F.target_week <= H - 1])
    m3 = tm.run("demand_train_final_model", dm.fit_fixed, tr3, cfg, cats, best)
    fut = F[F.origin == sp["future_origin"]].copy()
    s = time.perf_counter()
    pf = dm.conformal_apply(fut, dm.predict(m3, fut, cats), calib)
    t_inf_future = time.perf_counter() - s
    insuff = (fut.history_status == "INSUFFICIENT_HISTORY").to_numpy()
    pf.loc[insuff, ["p10", "p50", "p90"]] = np.nan
    fut = fut.join(pf)
    validation += check_splits(tr1, va, tr2, te, tr3, cfg)
    validation += check_forecasts(te.join(pt), "demand_test")
    validation += check_forecasts(fut, "demand_future", allow_nan_mask=insuff)
    for q, m in m2.items():
        m.save_model(str(out / "models" / f"demand_lgbm_q{int(q * 100):02d}_eval.txt"))
    for q, m in m3.items():
        m.save_model(str(out / "models" / f"demand_lgbm_q{int(q * 100):02d}_final.txt"))
    imp = pd.DataFrame({"feature": FEATURES, **{f"gain_q{int(q * 100)}": m3[q].feature_importance("gain") for q in m3}})
    imp.sort_values("gain_q50", ascending=False).to_csv(out / "models" / "demand_feature_importance.csv", index=False)

    # ------------------------------------------------------------------ 5. nguồn cung
    vc = panel.vc
    R = _supply_receipts_matrix(tables, vc, H)
    rng = np.random.default_rng(seed + 1)
    sva, _, te1, tmc1 = _supply_run(tables, vc, sp["val_origin_list"], cfg, R, H, rng)
    sva = sva[sva.y.notna()]
    sup_pts_va = sva[["PLAN", "PLAN_x_RATIO"]]
    s_calib = dm.conformal_fit(sva, sva[["p10", "p50", "p90"]])
    s_bq = dm.baseline_interval_fit(sva, sup_pts_va)
    ste, ste_sims, te2, tmc2 = _supply_run(tables, vc, sp["test_origins"], cfg, R, H, rng, keep_sims=True)
    ste_raw = ste[["p10", "p50", "p90"]].copy()
    ste_cal = dm.conformal_apply(ste, ste_raw, s_calib)
    s_btq = dm.baseline_quantiles(ste, ste[["PLAN", "PLAN_x_RATIO"]], s_bq)
    sup_methods = {"EB_MonteCarlo": ste_cal, "EB_MonteCarlo_uncalibrated": ste_raw,
                   "PLAN": s_btq["PLAN"], "PLAN_x_RATIO": s_btq["PLAN_x_RATIO"]}
    ste_m = _with_meta(ste, panel, "vc")
    scols = ["vc_id", "origin", "h", "target_week", "y", "scale", "history_status", "supply_status",
             "source_vendor_id", "category_slug", "business_type", "warehouse_province"]
    sup_long = _long(ste_m, sup_methods, scols)
    sup_tables = _eval_tables(sup_long, {
        "overall": [], "by_horizon": ["h"], "by_category": ["category_slug"], "by_warehouse": ["warehouse_province"],
        "by_business_type": ["business_type"], "by_history_status": ["history_status"],
        "by_supply_status": ["supply_status"], "by_vendor": ["source_vendor_id"]})
    # toàn sàn theo nhóm hàng: EB-MC dùng kịch bản đồng thời; baseline cộng điểm
    mrows = []
    for T, (sims, _) in ste_sims.items():
        act = ste[ste.origin == T].vc_id.unique()
        for c in sorted(vc.category_slug.unique()):
            idx = np.intersect1d(vc.vc_id[vc.category_slug == c].to_numpy(), act)
            tot = sims[idx].sum(0)
            q = np.quantile(tot, [0.1, 0.5, 0.9], axis=1)
            for h in range(4):
                if T + h >= H:
                    continue
                y = R[idx, T + h].sum()
                pl = ste[(ste.origin == T) & (ste.h == h + 1) & ste.vc_id.isin(idx)]
                mrows.append(dict(method="EB_MonteCarlo (kịch bản đồng thời, chưa hiệu chỉnh)", origin=T, h=h + 1,
                                  category_slug=c, y=y, p10=q[0, h], p50=q[1, h], p90=q[2, h]))
                for b in ("PLAN", "PLAN_x_RATIO"):
                    v = pl[b].sum()
                    mrows.append(dict(method=b, origin=T, h=h + 1, category_slug=c, y=y, p10=v, p50=v, p90=v))
    magg = pd.DataFrame(mrows)
    sup_tables["marketplace_by_category"] = grouped_scores(magg, ["category_slug"])
    sup_tables["marketplace_overall"] = grouped_scores(magg, [])
    validation += check_forecasts(ste_cal.assign(h=ste.h), "supply_test")

    spl, _, _, _ = _supply_run(tables, vc, sp["plot_origin_list"], cfg, R, H, rng)
    spl = spl[spl.h == 1]
    spl = spl[["vc_id", "target_week", "y"]].join(dm.conformal_apply(spl, spl[["p10", "p50", "p90"]], s_calib))

    s = time.perf_counter()
    sfut, sfut_sims, _, _ = _supply_run(tables, vc, [sp["future_origin"]], cfg, R, H, rng, keep_sims=True)
    t_inf_supply_future = time.perf_counter() - s
    sims_f, est_f = sfut_sims[sp["future_origin"]]
    sfut = sfut.join(dm.conformal_apply(sfut, sfut[["p10", "p50", "p90"]], s_calib), rsuffix="_cal")
    for c in ("p10", "p50", "p90"):
        sfut[f"{c}_uncalibrated"] = sfut[c]
        sfut[c] = sfut[f"{c}_cal"]
    sfut = sfut.drop(columns=["p10_cal", "p50_cal", "p90_cal"])
    validation += check_forecasts(sfut, "supply_future")
    eb = vc[["vc_id", "source_vendor_id", "category_slug"]].assign(
        f_hat=est_f["f_hat"], f_var=est_f["f_var"], p_fail=est_f["p0"], n_resolved_plans=est_f["n_resolved"],
        historical_raw_ratio=est_f["base_ratio"],
        **{f"delay_p_{d:+d}": est_f["pi"][:, i] for i, d in enumerate(sm.DELAY_SUPPORT)})
    eb.to_csv(out / "models" / "supply_eb_parameters_final.csv", index=False)
    (out / "models" / "supply_eb_global_final.json").write_text(json.dumps(dict(
        m_category_confidence={f"{c}|{k}": v for (c, k), v in est_f["m_ck"].items()},
        p_split=est_f["p_split"], first_split_fraction=est_f["first_frac"], idio_log_sd=est_f["sig_i"],
        p_follow_up=est_f["p_follow"], beta_binomial_strength=est_f["a_fail"],
        dirichlet_strength=est_f["a_delay"], within_vendor_var=est_f["sig_w"]), indent=2, ensure_ascii=False),
        encoding="utf-8")

    # ------------------------------------------------------------------ 6. đầu ra tương lai (tương thích BE)
    T0 = sp["future_origin"]
    gen_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    fd = _with_meta(fut.reset_index(drop=True), panel)
    demand_out = pd.DataFrame({
        "run_id": run_id, "generated_at": gen_at, "model_version": MODEL_VERSION,
        "forecast_origin_week": T0, "forecast_origin_date": week_start(T0).isoformat(),
        "vendor_id": fd.vendor_id, "source_vendor_id": fd.source_vendor_id, "vendor_name": fd.display_name,
        "category_slug": fd.category_slug, "category_name": fd.category_slug.map(CATEGORY_NAMES),
        "delivery_region": fd.delivery_region, "delivery_region_name": fd.delivery_region.map(REGION_NAMES),
        "target_week": fd.target_week, "target_week_start": [week_start(int(w)).isoformat() for w in fd.target_week],
        "horizon_weeks": fd.h, "unit": "kg",
        "committed_kg": fd.committed.round(2),
        "additional_p50_kg": (fd.p50 - fd.committed).round(2),
        "total_p10_kg": fd.p10.round(2), "total_p50_kg": fd.p50.round(2), "total_p90_kg": fd.p90.round(2),
        "history_weeks": fd.hist_weeks, "forecast_status": fd.history_status,
        "visibility": "VENDOR_OWN_AND_ADMIN",
    })
    demand_out.to_csv(out / "forecasts" / "demand_forecast_next_4_weeks.csv", index=False, encoding="utf-8")

    vd = _with_meta(sfut, panel, "vc")
    inv0 = panel.VC_INV[:, H - 1]
    supply_out = pd.DataFrame({
        "run_id": run_id, "generated_at": gen_at, "model_version": MODEL_VERSION,
        "forecast_origin_week": T0, "forecast_origin_date": week_start(T0).isoformat(),
        "vendor_id": vd.vendor_id, "source_vendor_id": vd.source_vendor_id, "vendor_name": vd.display_name,
        "category_slug": vd.category_slug, "category_name": vd.category_slug.map(CATEGORY_NAMES),
        "warehouse_province": vd.warehouse_province,
        "target_week": vd.target_week, "target_week_start": [week_start(int(w)).isoformat() for w in vd.target_week],
        "horizon_weeks": vd.h, "unit": "kg",
        "on_hand_at_origin_kg": inv0[vd.vc_id].round(2),
        "declared_plan_kg": vd.declared_nominal_kg.round(2), "declared_confirmed_kg": vd.declared_confirmed_kg.round(2),
        "declared_uncertain_kg": vd.declared_uncertain_kg.round(2), "overdue_plans": vd.overdue_plans,
        "expected_from_declared_plans_kg": vd.from_plans_mean.round(2),
        "expected_from_undeclared_plans_kg": vd.undeclared_plans_mean.round(2),
        "expected_unplanned_kg": vd.unplanned_mean.round(2), "expected_total_kg": vd["mean"].round(2),
        "new_supply_p10_kg": vd.p10.round(2), "new_supply_p50_kg": vd.p50.round(2), "new_supply_p90_kg": vd.p90.round(2),
        "supply_status": vd.supply_status, "history_status": vd.history_status,
        "n_resolved_plans": vd.n_resolved_plans, "visibility": "VENDOR_OWN_AND_ADMIN",
    })
    supply_out.to_csv(out / "forecasts" / "supply_forecast_next_4_weeks.csv", index=False, encoding="utf-8")

    fut_bal = fut.copy()
    for c in ("p10", "p50", "p90"):
        fut_bal[c] = fut_bal[c].fillna(fut_bal.committed)
    fut_bal = fut_bal.merge(panel.series[["series_id", "vc_id", "vendor_id"]], on="series_id")
    bal = vendor_balance(fut_bal, sfut, vc, inv0, cfg)
    bal.insert(0, "run_id", run_id)
    bal.insert(1, "forecast_origin_week", T0)
    bal["visibility"] = "VENDOR_OWN_AND_ADMIN"
    bal.round(2).to_csv(out / "forecasts" / "vendor_balance_next_4_weeks.csv", index=False, encoding="utf-8")

    dagg = demand_aggregates(fut_bal, cfg)
    active_vc = sfut.vc_id.unique()
    sims_active = np.zeros_like(sims_f)
    sims_active[active_vc] = sims_f[active_vc]
    sagg = supply_aggregates(sfut, sims_active, vc, T0, cfg)
    inv_cat = pd.Series(inv0).groupby(vc.category_slug.to_numpy()).sum()
    mbal = marketplace_balance(dagg, sagg, inv_cat, cfg)
    for df_, name in ((dagg, "marketplace_demand"), (sagg, "marketplace_supply"), (mbal, "marketplace_balance_by_category")):
        df_.insert(0, "run_id", run_id)
        df_.round(2).to_csv(out / "forecasts" / f"{name}_next_4_weeks.csv", index=False, encoding="utf-8")

    # ------------------------------------------------------------------ 7. Vendor đại diện + biểu đồ
    rep = select_representative(panel, tables, R, min(sp["test_origins"]), T0)
    sid, k = rep["series_id"], rep["vc_id"]
    vname, cname = rep["vendor_name"], CATEGORY_NAMES[rep["category_slug"]]
    hist_lo = min(sp["test_origins"]) - 40
    hist = pd.DataFrame({"week_index": np.arange(hist_lo, H), "y": panel.Y[sid, hist_lo:H]})
    tp = plot_dem[plot_dem.series_id == sid].sort_values("target_week")
    fp = fut[fut.series_id == sid].sort_values("target_week")
    demand_chart(out / "figures" / "bieu_do_1_du_bao_nhu_cau.png",
                 f"Hình 1. Dự báo nhu cầu thu mua của Vendor\n{vname} – {cname} – khu vực giao: {REGION_NAMES[rep['delivery_region']]}",
                 hist, tp, fp, min(sp["test_origins"]), T0)
    pvs = tables["fact_supply_plan_versions"]
    final = pvs.sort_values(["plan_id", "version"]).groupby("plan_id").tail(1)
    final = final[(final.status == "ACTIVE") & (final.vendor_id == rep["vendor_id"])
                  & (final.category_slug == rep["category_slug"])]
    planned = final.groupby("planned_week").planned_qty_kg.sum()
    shist = pd.DataFrame({"week_index": np.arange(hist_lo, H), "y": R[k, hist_lo:H],
                          "planned": planned.reindex(np.arange(hist_lo, H)).fillna(0).to_numpy()})
    stp = spl[spl.vc_id == k].sort_values("target_week")
    sfp = sfut[sfut.vc_id == k].sort_values("target_week").rename(columns={"declared_nominal_kg": "declared"})
    supply_chart(out / "figures" / "bieu_do_2_du_bao_nguon_cung.png",
                 f"Hình 2. Dự báo nguồn cung của Vendor\n{vname} – {cname} – kho hàng: {rep['warehouse_province']}",
                 shist, stp, sfp, min(sp["test_origins"]), T0)
    rep_out = dict(rep, demand_future=fp[["target_week", "h", "committed", "p10", "p50", "p90"]].round(1).to_dict("records"),
                   supply_future=sfp[["target_week", "h", "declared", "p10", "p50", "p90", "supply_status"]].round(1).to_dict("records"),
                   balance=bal[bal.vc_id == k][["h", "d_p50", "s_p50", "inventory_start_kg", "base_end_inventory_kg",
                                                 "shortage_risk", "surplus_risk", "balance_label"]].round(1).to_dict("records"),
                   demand_test_h1=score_frame(tp.dropna(subset=["y"])) if len(tp) else None,
                   supply_test_h1=score_frame(stp.dropna(subset=["y"])) if len(stp) else None)

    # ------------------------------------------------------------------ 8. lưu đánh giá + metadata
    ev = out / "evaluation"
    for name, df_ in dem_tables.items():
        df_.round(4).to_csv(ev / f"demand_metrics_{name}.csv", index=False)
    for name, df_ in sup_tables.items():
        df_.round(4).to_csv(ev / f"supply_metrics_{name}.csv", index=False)
    dem_long.to_parquet(ev / "demand_test_predictions.parquet", index=False)
    sup_long.to_parquet(ev / "supply_test_predictions.parquet", index=False)
    calib_out = dict(demand={k_: v for k_, v in calib.items()}, supply={k_: v for k_, v in s_calib.items()},
                     demand_baseline_residual_quantiles=bq, supply_baseline_residual_quantiles=s_bq,
                     demand_best_iterations={str(q): v for q, v in best.items()})
    (out / "models" / "calibration_and_iterations.json").write_text(json.dumps(calib_out, indent=2), encoding="utf-8")

    timings = dict(tm.t)
    timings.update(demand_inference_test_s=round(t_inf_demand, 4), demand_inference_future_s=round(t_inf_future, 4),
                   supply_estimate_val_s=round(te1, 4), supply_mc_val_s=round(tmc1, 4),
                   supply_estimate_test_s=round(te2, 4), supply_mc_test_s=round(tmc2, 4),
                   supply_future_total_s=round(t_inf_supply_future, 4),
                   demand_test_rows=int(len(te)), supply_test_rows=int(len(ste)),
                   supply_n_sims=cfg["supply"]["n_sims"])
    fail = [v for v in validation if not v["passed"]]
    (out / "validation_report.json").write_text(json.dumps(dict(n_checks=len(validation), n_failed=len(fail),
                                                                checks=validation), indent=2, ensure_ascii=False),
                                                encoding="utf-8")
    repo = FORECAST_ROOT.parent
    meta = dict(
        run_id=run_id, generated_at=gen_at, model_version=MODEL_VERSION, config=cfg, seed=seed,
        python=platform.python_version(), platform=platform.platform(),
        libraries=dict(numpy=np.__version__, pandas=pd.__version__, lightgbm=lightgbm.__version__,
                       scipy=scipy.__version__, matplotlib=matplotlib.__version__),
        git=dict(backend=_git(repo), frontend=_git(repo.parent / "Kaggri-Trade-Fe")),
        timings_seconds=timings, data_rows={k_: int(len(v)) for k_, v in tables.items()},
        n_demand_series=int(len(panel.series)), n_supply_series=int(len(vc)),
        demand_test_insufficient_rows_excluded=n_insuff_test, representative=rep_out,
    )
    (out / "run_metadata.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    write_tables_md(out, dem_tables, sup_tables, timings, meta, demand_out, supply_out, bal, dagg, sagg, mbal, imp)
    if fail:
        raise RuntimeError(f"{len(fail)} kiểm tra hợp lệ thất bại: {[f['check'] for f in fail]}")
    return meta


def select_representative(panel, tables, R, test_start: int, origin: int) -> dict:
    """Chọn chuỗi đại diện theo ĐẶC ĐIỂM DỮ LIỆU trước giai đoạn kiểm thử (không dùng kết quả kiểm thử).

    Điều kiện: đủ lịch sử từ tuần 0, khu vực giao là khu vực sở tại, Vendor có >= 20 kế hoạch trước kiểm thử
    và có kế hoạch đã khai báo tại mốc dự báo. Chọn chuỗi gần trung vị nhất theo (log mức nhu cầu, tỷ lệ tuần
    bằng 0, hệ số biến thiên) - tức là chuỗi "điển hình", không phải chuỗi dễ dự báo nhất.
    """
    s = panel.series
    pv = tables["fact_supply_plan_versions"]
    n_plans = pv[pv.planned_week < test_start].groupby(["vendor_id", "category_slug"]).plan_id.nunique()
    fut_plans = pv[(pv.created_week <= origin - 1) & (pv.planned_week >= origin)].groupby(
        ["vendor_id", "category_slug"]).plan_id.nunique()
    Y = panel.Y[:, :test_start]
    with np.errstate(all="ignore"):
        mean = np.nanmean(Y, 1)
        zero = np.nanmean(Y == 0, 1)
        cv = np.nanstd(Y, 1) / mean
    cand = s.assign(mean=mean, zero=zero, cv=cv)
    cand["n_plans"] = [n_plans.get((v, c), 0) for v, c in zip(cand.vendor_id, cand.category_slug)]
    cand["fut_plans"] = [fut_plans.get((v, c), 0) for v, c in zip(cand.vendor_id, cand.category_slug)]
    cand = cand[(cand.start_week == 0) & cand.is_home_region & (cand.n_plans >= 20) & (cand.fut_plans > 0)
                & (cand["mean"] > 0)].copy()
    feats = np.c_[np.log(cand["mean"]), cand.zero, cand.cv]
    allf = np.c_[np.log(np.where(mean > 0, mean, np.nan)), zero, cv]
    med = np.nanmedian(allf, 0)
    sd = np.nanstd(allf, 0)
    cand["dist"] = np.sqrt((((feats - med) / sd) ** 2).sum(1))
    r = cand.sort_values("dist").iloc[0]
    return dict(series_id=int(r.series_id), vc_id=int(r.vc_id), vendor_id=r.vendor_id,
                source_vendor_id=r.source_vendor_id, vendor_name=r.display_name, category_slug=r.category_slug,
                delivery_region=r.delivery_region, warehouse_province=r.warehouse_province,
                business_type=r.business_type,
                selection=dict(rule="gần trung vị (log mức, tỷ lệ tuần 0, CV) trong các chuỗi đủ lịch sử, khu vực sở tại, "
                                    "có kế hoạch cung ứng", mean_weekly_kg_pre_test=round(float(r["mean"]), 1),
                               zero_week_share=round(float(r.zero), 3), cv=round(float(r.cv), 3),
                               population_median=dict(mean_weekly_kg=round(float(np.exp(med[0])), 1),
                                                      zero_week_share=round(float(med[1]), 3), cv=round(float(med[2]), 3)),
                               distance=round(float(r.dist), 3)))


def _md(df: pd.DataFrame, cols=None, fmt=None) -> str:
    df = df[cols] if cols else df
    fmt = fmt or {}
    head = "| " + " | ".join(map(str, df.columns)) + " |\n|" + "---|" * len(df.columns) + "\n"
    lines = []
    for _, r in df.iterrows():
        cells = []
        for c in df.columns:
            v = r[c]
            if v is None or (isinstance(v, float) and np.isnan(v)):
                cells.append("N/A")
            elif isinstance(v, (float, np.floating)):
                cells.append(fmt.get(c, "{:,.3f}").format(v))
            else:
                cells.append(str(v))
        lines.append("| " + " | ".join(cells) + " |")
    return head + "\n".join(lines) + "\n"


MCOLS = ["MAE", "RMSE", "WAPE", "Bias_pct", "Pinball_mean", "Coverage_P10_P90", "Mean_Interval_Width"]
FMT = {"MAE": "{:,.1f}", "RMSE": "{:,.1f}", "Pinball_mean": "{:,.1f}", "Mean_Interval_Width": "{:,.1f}",
       "actual_sum": "{:,.0f}"}


def write_tables_md(out, dt, st, timings, meta, demand_out, supply_out, bal, dagg, sagg, mbal, imp):
    L = [f"# Bảng kết quả thực nghiệm (tự sinh) – run `{meta['run_id']}`\n",
         "Dữ liệu: MÔ PHỎNG theo cấu trúc Kaggri. Đơn vị khối lượng: kg/tuần. WAPE = Σ|y−P50| / Σ|y|. "
         "Bias_pct = (ΣP50 − Σy)/Σy. Coverage = tỷ lệ y ∈ [P10, P90] (danh nghĩa 80%).\n"]
    L.append("\n## 1. Nhu cầu – toàn bộ tập kiểm thử\n")
    L.append(_md(dt["overall"], ["method", "n"] + MCOLS, FMT))
    L.append("\n## 2. Nhu cầu – theo tầm dự báo\n")
    L.append(_md(dt["by_horizon"].sort_values(["h", "method"]), ["h", "method"] + MCOLS, FMT))
    L.append("\n## 3. Nhu cầu – theo nhóm nông sản (LGBM_Quantile và baseline tốt nhất)\n")
    L.append(_md(dt["by_category"][dt["by_category"].method.isin(["LGBM_Quantile", "MA4", "SeasonalNaive"])]
                 .sort_values(["category_slug", "method"]), ["category_slug", "method", "n"] + MCOLS, FMT))
    L.append("\n## 4. Nhu cầu – theo khu vực giao hàng\n")
    L.append(_md(dt["by_region"][dt["by_region"].method.isin(["LGBM_Quantile", "MA4", "SeasonalNaive"])]
                 .sort_values(["delivery_region", "method"]), ["delivery_region", "method", "n"] + MCOLS, FMT))
    L.append("\n## 5. Nhu cầu – theo nhóm lịch sử và loại hình Vendor\n")
    L.append(_md(dt["by_history_group"].sort_values(["history_group", "method"]), ["history_group", "method", "n"] + MCOLS, FMT))
    L.append(_md(dt["by_business_type"][dt["by_business_type"].method.isin(["LGBM_Quantile", "MA4"])]
                 .sort_values(["business_type", "method"]), ["business_type", "method", "n"] + MCOLS, FMT))
    L.append("\n## 6. Nhu cầu – cấp toàn sàn (tổng theo nhóm hàng x tuần; chỉ số điểm trên tổng P50)\n")
    L.append(_md(dt["marketplace_overall"], None, FMT))
    L.append("\n## 7. Nguồn cung – toàn bộ tập kiểm thử\n")
    L.append(_md(st["overall"], ["method", "n"] + MCOLS, FMT))
    L.append("\n## 8. Nguồn cung – theo tầm dự báo\n")
    L.append(_md(st["by_horizon"].sort_values(["h", "method"]), ["h", "method"] + MCOLS, FMT))
    L.append("\n## 9. Nguồn cung – theo nhóm nông sản\n")
    L.append(_md(st["by_category"][st["by_category"].method.isin(["EB_MonteCarlo", "PLAN", "PLAN_x_RATIO"])]
                 .sort_values(["category_slug", "method"]), ["category_slug", "method", "n"] + MCOLS, FMT))
    L.append("\n## 10. Nguồn cung – theo mức lịch sử, trạng thái khai báo, kho hàng\n")
    L.append(_md(st["by_history_status"].sort_values(["history_status", "method"]), ["history_status", "method", "n"] + MCOLS, FMT))
    L.append(_md(st["by_supply_status"].sort_values(["supply_status", "method"]), ["supply_status", "method", "n"] + MCOLS, FMT))
    L.append(_md(st["by_warehouse"][st["by_warehouse"].method.isin(["EB_MonteCarlo", "PLAN_x_RATIO"])]
                 .sort_values(["warehouse_province", "method"]), ["warehouse_province", "method", "n"] + MCOLS, FMT))
    L.append("\n## 11. Nguồn cung – cấp toàn sàn theo nhóm hàng (EB-MC: phân vị từ kịch bản đồng thời)\n")
    L.append(_md(st["marketplace_overall"], ["method", "n"] + MCOLS, FMT))
    L.append("\n## 12. Thời gian thực thi (giây)\n")
    L.append(_md(pd.DataFrame([{"công đoạn": k, "giá trị": v} for k, v in timings.items()]), None, {"giá trị": "{:,.4f}"}))
    L.append("\n## 13. Mức quan trọng đặc trưng (gain, mô hình P50 cuối, top 12)\n")
    L.append(_md(imp.sort_values("gain_q50", ascending=False).head(12), None, {c: "{:,.0f}" for c in imp.columns}))
    L.append("\n## 14. Dự báo tương lai – thống kê trạng thái\n")
    L.append(_md(demand_out.groupby(["horizon_weeks", "forecast_status"]).size().rename("n").reset_index()))
    L.append(_md(supply_out.groupby(["horizon_weeks", "supply_status", "history_status"]).size().rename("n").reset_index()))
    L.append(_md(bal.groupby(["h", "balance_label"]).size().rename("n").reset_index()))
    L.append("\n## 15. Toàn sàn – nhu cầu & nguồn cung theo nhóm hàng (4 tuần tới)\n")
    L.append(_md(mbal[["category_name", "h", "committed_kg", "sum_p50_kg", "comonotonic_lower_kg", "comonotonic_upper_kg",
                       "p10_kg", "p50_kg", "p90_kg", "inventory_start_kg", "base_end_inventory_kg", "indicative_label"]],
                 None, {c: "{:,.0f}" for c in mbal.columns}))
    L.append("\n## 16. Vendor đại diện\n")
    r = meta["representative"]
    L.append("```json\n" + json.dumps(r, indent=2, ensure_ascii=False, default=str) + "\n```\n")
    (Path(out) / "report_tables.md").write_text("".join(L), encoding="utf-8")
