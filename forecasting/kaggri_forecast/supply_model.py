"""Dự báo nguồn cung mới của Vendor x nhóm nông sản (kho = tỉnh của Vendor) cho 4 tuần tới.

Phương pháp đề xuất (EB-MC), tại mốc T chỉ dùng kế hoạch có created_week <= T-1 và hàng nhập <= T-1:
1. Trạng thái kế hoạch: lấy phiên bản MỚI NHẤT đã biết của mỗi kế hoạch (không cộng trùng các phiên bản),
   bỏ kế hoạch đã hủy, xác định phần đã nhận.
2. Ước lượng trên các kế hoạch đã kết thúc (tuần kế hoạch + R <= T-1):
   - tỷ lệ thực hiện trung bình theo (nhóm, mức chắc chắn) m_ck;
   - hệ số tin cậy Vendor f_v co rút về 1 bằng Empirical Bayes chuẩn (James-Stein / Normal-Normal);
   - xác suất thất bại p0 co rút Beta-Binomial; phân phối độ lệch thời gian co rút Dirichlet-Multinomial.
     Độ mạnh prior được chọn bằng marginal likelihood trên dữ liệu lịch sử (empirical Bayes).
   - cú sốc chung theo (nhóm, tuần) để mô phỏng tương quan giữa các Vendor.
3. Monte Carlo: với mỗi kế hoạch còn hiệu lực (kể cả kế hoạch trễ hạn chưa giao), mô phỏng thất bại
   (cập nhật hậu nghiệm theo thời gian đã trễ), độ trễ có điều kiện, tách đợt giao, sản lượng thực hiện;
   cộng thêm nguồn cung ngoài kế hoạch bằng bootstrap lịch sử của chính Vendor.
Baseline: PLAN (dùng nguyên kế hoạch, đúng hạn) và PLAN_x_RATIO (kế hoạch x tỷ lệ thực hiện TB lịch sử).
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.special import betaln, gammaln

DELAY_SUPPORT = np.arange(-1, 7)  # -1 (sớm 1 tuần) .. +6
A_GRID = np.array([2, 5, 10, 20, 50, 100, 200, 500])


def latest_versions(pv: pd.DataFrame, T: int) -> pd.DataFrame:
    known = pv[pv.created_week <= T - 1]
    return known.sort_values(["plan_id", "version"]).groupby("plan_id").tail(1)


def plan_receipts(rc: pd.DataFrame, T: int) -> pd.DataFrame:
    r = rc[(rc.receipt_week <= T - 1) & rc.plan_id.notna()]
    g = r.groupby("plan_id")
    out = g.agg(received=("qty_kg", "sum"), first_week=("receipt_week", "min"), last_week=("receipt_week", "max"),
                n_weeks=("receipt_week", "nunique"))
    first_qty = r[r.receipt_week == r.groupby("plan_id").receipt_week.transform("min")].groupby("plan_id").qty_kg.sum()
    out["first_qty"] = first_qty
    out.index = out.index.astype(int)
    return out


def _bb_strength(k: np.ndarray, n: np.ndarray, p: float) -> float:
    p = float(np.clip(p, 1e-3, 1 - 1e-3))
    ll = [np.sum(betaln(k + a * p, n - k + a * (1 - p)) - betaln(a * p, a * (1 - p))) for a in A_GRID]
    return float(A_GRID[int(np.argmax(ll))])


def _dm_strength(counts: np.ndarray, pi: np.ndarray) -> float:
    n = counts.sum(1)
    ll = []
    for a in A_GRID:
        ap = a * pi
        ll.append(np.sum(gammaln(a) - gammaln(n + a) + np.sum(gammaln(counts + ap) - gammaln(ap), axis=1)))
    return float(A_GRID[int(np.argmax(ll))])


def estimate(pv: pd.DataFrame, rc: pd.DataFrame, vc: pd.DataFrame, T: int, cfg: dict) -> dict:
    """Ước lượng tham số EB tại mốc T (chỉ dữ liệu <= T-1)."""
    R = cfg["supply"]["resolution_weeks"]
    lv = latest_versions(pv, T)
    lv = lv[(lv.status == "ACTIVE") & (lv.planned_week <= T - 1 - R)]
    rec = plan_receipts(rc, T)
    d = lv.join(rec, on="plan_id")
    d["received"] = d.received.fillna(0.0)
    d["ratio"] = d.received / d.planned_qty_kg
    d["failed"] = d.received <= 0
    d = d.merge(vc[["vendor_id", "category_slug", "vc_id"]], on=["vendor_id", "category_slug"])
    ok = d[~d.failed].copy()

    cats = sorted(vc.category_slug.unique())
    glob_mean = ok.ratio.mean() if len(ok) else 0.85
    conf_f = (ok.groupby("confidence").ratio.mean() / glob_mean).to_dict() if len(ok) else {}
    m_ck = {}
    for c in cats:
        oc = ok[ok.category_slug == c]
        mc = oc.ratio.mean() if len(oc) >= 15 else glob_mean
        for k in ("high", "medium", "estimated"):
            o = oc[oc.confidence == k]
            m_ck[(c, k)] = float(o.ratio.mean()) if len(o) >= 15 else float(mc * conf_f.get(k, 1.0))
    ok["z"] = ok.ratio / [m_ck[(c, k)] for c, k in zip(ok.category_slug, ok.confidence)]

    nvc = len(vc)
    f_hat = np.ones(nvc)
    f_var = np.zeros(nvc)
    n_ok = np.zeros(nvc)
    sig_w = {}
    for c in cats:
        oc = ok[ok.category_slug == c]
        idx = vc.vc_id[vc.category_slug == c].to_numpy()
        if len(oc) < 5:
            f_var[idx] = 0.02
            sig_w[c] = 0.15 ** 2
            continue
        g = oc.groupby("vc_id").z
        n, mean = g.size(), g.mean()
        within = (oc.z - oc.vc_id.map(mean)) ** 2
        s2w = float(within.sum() / max(1, len(oc) - len(n)))
        multi = n[n >= 3]
        tau2 = float(np.var(mean[multi.index], ddof=1) - np.mean(s2w / multi)) if len(multi) >= 3 else 0.01
        tau2 = max(tau2, 1e-4)
        sig_w[c] = s2w
        for k in idx:
            nk = n.get(k, 0)
            n_ok[k] = nk
            if nk == 0:
                f_var[k] = tau2
                continue
            B = tau2 / (tau2 + s2w / nk)
            f_hat[k] = 1 + B * (mean[k] - 1)
            f_var[k] = 1 / (1 / tau2 + nk / s2w)

    # thất bại (Beta-Binomial)
    p0 = np.zeros(nvc)
    n_res = np.zeros(nvc)
    a_fail = {}
    for c in cats:
        dc = d[d.category_slug == c]
        idx = vc.vc_id[vc.category_slug == c].to_numpy()
        pc = float(np.clip(dc.failed.mean() if len(dc) >= 20 else d.failed.mean() if len(d) else 0.04, 0.005, 0.5))
        g = dc.groupby("vc_id").failed
        k, n = g.sum(), g.size()
        a = _bb_strength(k.to_numpy(float), n.to_numpy(float), pc) if len(n) >= 3 else 50.0
        a_fail[c] = a
        for v in idx:
            kv, nv = float(k.get(v, 0)), float(n.get(v, 0))
            p0[v] = (kv + a * pc) / (nv + a)
            n_res[v] = nv

    # độ lệch thời gian (Dirichlet-Multinomial), tính trên tuần nhận đầu tiên
    okd = d[~d.failed].copy()
    okd["delay"] = np.clip(okd.first_week - okd.planned_week, DELAY_SUPPORT[0], DELAY_SUPPORT[-1]).astype(int)
    pi = np.zeros((nvc, len(DELAY_SUPPORT)))
    a_delay = {}
    for c in cats:
        oc = okd[okd.category_slug == c]
        idx = vc.vc_id[vc.category_slug == c].to_numpy()
        cnt_c = np.bincount(oc.delay - DELAY_SUPPORT[0], minlength=len(DELAY_SUPPORT)).astype(float) + 0.5
        pi_c = cnt_c / cnt_c.sum()
        counts = np.zeros((len(idx), len(DELAY_SUPPORT)))
        pos = {v: i for i, v in enumerate(idx)}
        for v, dl in zip(oc.vc_id, oc.delay):
            counts[pos[v], dl - DELAY_SUPPORT[0]] += 1
        has = counts.sum(1) > 0
        a = _dm_strength(counts[has], pi_c) if has.sum() >= 3 else 20.0
        a_delay[c] = a
        pi[idx] = (counts + a * pi_c) / (counts.sum(1, keepdims=True) + a)

    # tách đợt giao, cú sốc chung, nhiễu riêng
    multi = okd.n_weeks >= 2
    p_split = float(multi.mean()) if len(okd) else 0.2
    first_frac = float((okd.first_qty / okd.received)[multi].mean()) if multi.any() else 0.6
    ok["u"] = np.log(np.clip(ok.z / f_hat[ok.vc_id], 1e-3, None))
    cw = ok.groupby(["category_slug", "planned_week"]).u.mean()
    resid = ok.u - pd.MultiIndex.from_frame(ok[["category_slug", "planned_week"]]).map(cw)
    sig_i = float(np.nanstd(resid)) if len(ok) > 10 else 0.12
    pools = {}
    lo = T - 1 - R - 104
    for c in cats:
        s = cw.get(c, pd.Series(dtype=float))
        s = s[s.index >= lo] if len(s) else s
        pools[c] = s.to_numpy() if len(s) >= 10 else cw[cw.index.get_level_values(1) >= lo].to_numpy()
        if len(pools[c]) == 0:
            pools[c] = np.zeros(1)
    # follow-up khi đợt đầu nhỏ so với kỳ vọng
    exp_tot = np.array([m_ck[(c, k)] for c, k in zip(okd.category_slug, okd.confidence)]) * okd.planned_qty_kg * f_hat[okd.vc_id]
    small = (okd.first_qty / exp_tot) < 0.75
    p_follow = float(multi[small].mean()) if small.sum() >= 10 else p_split

    # tỷ lệ thực hiện TB thô (baseline PLAN_x_RATIO)
    raw_ratio = d.groupby("vc_id").ratio.mean()
    cat_ratio = d.groupby("category_slug").ratio.mean()
    base_ratio = np.array([raw_ratio.get(k, cat_ratio.get(c, d.ratio.mean() if len(d) else 1.0))
                           for k, c in zip(vc.vc_id, vc.category_slug)])
    return dict(T=T, m_ck=m_ck, f_hat=f_hat, f_var=f_var, n_ok=n_ok, n_resolved=n_res, p0=p0, pi=pi,
                p_split=p_split, first_frac=first_frac, sig_i=sig_i, pools=pools, p_follow=p_follow,
                base_ratio=np.nan_to_num(base_ratio, nan=1.0), a_fail=a_fail, a_delay=a_delay, sig_w=sig_w)


def forecast(pv: pd.DataFrame, rc: pd.DataFrame, vc: pd.DataFrame, T: int, cfg: dict, est: dict,
             rng: np.random.Generator) -> tuple[pd.DataFrame, np.ndarray]:
    """Trả về bảng dự báo (vc x h) và mảng kịch bản [n_vc, 4, n_sims] (dùng để tổng hợp toàn sàn)."""
    n_sims, R = cfg["supply"]["n_sims"], cfg["supply"]["resolution_weeks"]
    nvc = len(vc)
    sims = np.zeros((nvc, 4, n_sims))
    plan_part = np.zeros((nvc, 4, n_sims))
    key = vc.set_index(["vendor_id", "category_slug"]).vc_id
    lv = latest_versions(pv, T)
    lv = lv[(lv.status == "ACTIVE") & (lv.planned_week >= T - R) & (lv.planned_week <= T + 4)].copy()
    lv["vc_id"] = key.reindex(pd.MultiIndex.from_frame(lv[["vendor_id", "category_slug"]])).to_numpy().astype(int)
    rec = plan_receipts(rc, T)
    lv = lv.join(rec, on="plan_id")
    lv["received"] = lv.received.fillna(0.0)
    cats = vc.category_slug.to_numpy()

    # cú sốc chung theo (nhóm, tuần, kịch bản) - dùng chung cho mọi Vendor cùng nhóm
    ucats = sorted(set(cats))
    common = {}
    for c in ucats:
        pool = est["pools"][c]
        draw = rng.choice(pool, size=(4 + 2, n_sims))
        common[c] = draw - np.log(np.mean(np.exp(pool)))  # chuẩn hóa để E[exp(common)] = 1
    sig_i = est["sig_i"]
    f_draw = np.maximum(est["f_hat"][:, None] + np.sqrt(est["f_var"])[:, None] * rng.standard_normal((nvc, n_sims)),
                        0.05)

    for r in lv.itertuples():
        k = r.vc_id
        m = est["m_ck"][(r.category_slug, r.confidence)]
        exp_total = r.planned_qty_kg * m
        if r.received > 0:
            # đã nhận một phần: có thể còn đợt giao tiếp theo ngay tuần T
            if (r.last_week == T - 1 and r.n_weeks == 1
                    and r.received < 0.75 * exp_total * est["f_hat"][k]):
                go = rng.random(n_sims) < est["p_follow"]
                rem = np.maximum(exp_total * f_draw[k] - r.received, 0) * np.exp(
                    rng.normal(-sig_i ** 2 / 2, sig_i, n_sims))
                plan_part[k, 0, :] += np.where(go, rem, 0.0)
            continue
        e = (T - 1) - r.planned_week
        pi = est["pi"][k]
        surv = pi[DELAY_SUPPORT > e].sum()
        if surv <= 1e-9:
            continue
        p0 = est["p0"][k]
        p_post = p0 / (p0 + (1 - p0) * surv)
        cond = np.where(DELAY_SUPPORT > e, pi, 0) / surv
        d = rng.choice(DELAY_SUPPORT, size=n_sims, p=cond)
        alive = rng.random(n_sims) >= p_post
        arr = r.planned_week + d
        hidx = np.clip(arr - T, 0, 4 + 1)
        cs = common[r.category_slug][hidx, np.arange(n_sims)]
        ratio = m * f_draw[k] * np.exp(cs + rng.normal(-sig_i ** 2 / 2, sig_i, n_sims))
        qty = np.where(alive, r.planned_qty_kg * ratio, 0.0)
        split = rng.random(n_sims) < est["p_split"]
        q1 = np.where(split, qty * est["first_frac"], qty)
        q2 = qty - q1
        for wk, q in ((arr, q1), (arr + 1, q2)):
            h = wk - T
            ok = (h >= 0) & (h < 4)
            plan_part[k, h[ok], np.nonzero(ok)[0]] += q[ok]

    # nguồn cung ngoài kế hoạch: bootstrap lịch sử của chính Vendor x nhóm
    L = cfg["supply"]["unplanned_lookback_weeks"]
    un = rc[(rc.source == "UNPLANNED") & (rc.receipt_week <= T - 1) & (rc.receipt_week >= T - L)]
    un = un.groupby(["vendor_id", "category_slug", "receipt_week"]).qty_kg.sum()
    hist_weeks = np.clip(T - vc.onboard_week.clip(lower=0).to_numpy(), 0, None)
    unpl = np.zeros((nvc, 4, n_sims))
    un_keys = set(un.index.droplevel(2)) if len(un) else set()
    for k, (v, c) in enumerate(zip(vc.vendor_id, vc.category_slug)):
        lw = int(min(L, hist_weeks[k]))
        if lw < cfg["supply"]["min_vendor_history_weeks"]:
            continue
        series = np.zeros(lw)
        if (v, c) in un_keys:
            s = un.loc[(v, c)]
            for wk, q in s.items():
                if wk >= T - lw:
                    series[wk - (T - lw)] = q
        if series.sum() > 0:
            unpl[k] = rng.choice(series, size=(4, n_sims))
    # kế hoạch CHƯA KHAI BÁO tại T (sẽ được tạo sau T nhưng giao trong 4 tuần tới):
    # U[k, T', h] = hàng nhập tuần T'+h-1 từ kế hoạch có phiên bản đầu tiên tạo >= T', với T'+3 <= T-1.
    first_created = pv.groupby("plan_id").created_week.min()
    rp = rc[(rc.source == "PLANNED") & (rc.receipt_week <= T - 1)].copy()
    rp["c0"] = rp.plan_id.astype(int).map(first_created).to_numpy()
    rp["vc_id"] = key.reindex(pd.MultiIndex.from_frame(rp[["vendor_id", "category_slug"]])).to_numpy().astype(int)
    o_lo, o_hi = T - 4 - L + 1, T - 4
    n_orig = o_hi - o_lo + 1
    U = np.zeros((nvc, n_orig, 4))
    w, c0, kk, qq = rp.receipt_week.to_numpy(), rp.c0.to_numpy(), rp.vc_id.to_numpy(), rp.qty_kg.to_numpy()
    for h in range(1, 5):
        To = w - h + 1
        ok = (c0 >= To) & (To >= o_lo) & (To <= o_hi)
        np.add.at(U, (kk[ok], To[ok] - o_lo, np.full(ok.sum(), h - 1)), qq[ok])
    undecl = np.zeros((nvc, 4, n_sims))
    first_orig = np.maximum(vc.onboard_week.clip(lower=0).to_numpy(), o_lo)
    for k in range(nvc):
        valid = np.arange(o_lo, o_hi + 1) >= first_orig[k]
        if valid.sum() < cfg["supply"]["min_vendor_history_weeks"]:
            continue
        for h in range(4):
            vals = U[k, valid, h]
            if vals.any():
                undecl[k, h] = rng.choice(vals, size=n_sims)
    sims = plan_part + unpl + undecl

    # khai báo danh nghĩa cho từng tuần (phục vụ baseline & hiển thị)
    nominal = np.zeros((nvc, 4))
    nominal_conf = np.zeros((nvc, 4))
    pend = lv[lv.received <= 0]
    for r in pend.itertuples():
        h = r.planned_week - T
        if 0 <= h < 4:
            nominal[r.vc_id, h] += r.planned_qty_kg
            if r.confidence == "high":
                nominal_conf[r.vc_id, h] += r.planned_qty_kg
    overdue = pend[pend.planned_week < T].groupby("vc_id").size()

    rows = []
    q = np.quantile(sims, [0.1, 0.5, 0.9], axis=2)
    for k in range(nvc):
        for h in range(4):
            plan_mass = float((plan_part[k, h] > 0).mean())
            rows.append(dict(vc_id=k, origin=T, h=h + 1, target_week=T + h,
                             p10=q[0, k, h], p50=q[1, k, h], p90=q[2, k, h], mean=sims[k, h].mean(),
                             from_plans_mean=plan_part[k, h].mean(), unplanned_mean=unpl[k, h].mean(),
                             undeclared_plans_mean=undecl[k, h].mean(),
                             declared_nominal_kg=nominal[k, h], declared_confirmed_kg=nominal_conf[k, h],
                             declared_uncertain_kg=nominal[k, h] - nominal_conf[k, h],
                             overdue_plans=int(overdue.get(k, 0)), prob_any_planned_arrival=plan_mass,
                             PLAN=nominal[k, h], PLAN_x_RATIO=nominal[k, h] * est["base_ratio"][k],
                             n_resolved_plans=int(est["n_resolved"][k]), hist_weeks=int(hist_weeks[k])))
    out = pd.DataFrame(rows)
    out["supply_status"] = np.where(out.prob_any_planned_arrival > 0, "HAS_DECLARED_PLAN", "NO_DECLARED_PLAN")
    out["history_status"] = np.select(
        [out.hist_weeks < 1, out.n_resolved_plans < 5], ["NOT_ACTIVE", "LOW_HISTORY"], "OK")
    return out, sims
