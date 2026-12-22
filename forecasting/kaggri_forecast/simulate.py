"""Bộ sinh dữ liệu mô phỏng theo tuần, tương thích nghiệp vụ Kaggri.

Nguyên tắc:
- Định danh Vendor/sản phẩm/danh mục/tỉnh lấy từ seed Kaggri (catalog.py).
- Chỉ sản phẩm đơn vị KG nằm trong phạm vi (khối lượng chuẩn hóa kg); sản phẩm BOX/BUNCH/PIECE bị loại.
- Nhu cầu được sinh ở mức ĐƠN HÀNG (Poisson phức hợp, kích thước đơn >= MOQ) rồi gộp theo tuần.
- Mỗi đơn có tuần tạo (created_week), tuần giao dự kiến (target_week), loại (IN_STOCK/PREORDER/RECURRING)
  và có thể bị hủy (cancelled_week) -> tái tạo được "nhu cầu đã cam kết" tại mọi mốc dự báo.
- Kế hoạch cung ứng có phiên bản (tạo/sửa/hủy) với thời điểm phát sinh; thực hiện bị lệch sản lượng,
  lệch thời gian, giao tách đợt, thất bại; có cú sốc thời tiết chung theo (nhóm hàng, tỉnh).
- Tồn kho tiến hóa: mở kỳ + nhập - bán - hư hao; thiếu hàng -> từ chối đơn và làm giảm đơn quan sát tuần sau.
- Chỉ lưu thông tin có thời điểm phát sinh <= tuần cuối lịch sử (155); thực tế tương lai không được lưu.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from .domain import CATEGORY_PROFILES, DELIVERY_REGIONS, PLAN_CONFIDENCE, REGION_ADJACENT, calendar_frame, week_start

BT_MULT = {"ENTERPRISE": 1.6, "COOPERATIVE": 1.25, "HOUSEHOLD_BUSINESS": 0.8, "INDIVIDUAL_PRODUCER": 0.6}
REGION_MARKET = {"MIEN_NAM": 1.15, "MIEN_BAC": 1.0, "MIEN_TRUNG": 0.75}
CONF_MEAN = {"high": 0.97, "medium": 0.88, "estimated": 0.72}
DELAY_OFFSETS = np.array([-1, 1, 2, 3, 4])
DELAY_BASE = np.array([0.12, 0.45, 0.25, 0.12, 0.06])
ADV_LEADS = np.array([1, 2, 3, 4])
ADV_LEAD_P = np.array([0.4, 0.3, 0.2, 0.1])


def _ar1(rng, shape, phi, sd):
    z = np.zeros(shape)
    eps = rng.normal(0, sd, shape)
    for t in range(1, shape[-1]):
        z[..., t] = phi * z[..., t - 1] + eps[..., t]
    return z


def _events(rng, shape, p, dur_lo, dur_hi, factor_lo, factor_hi):
    """Ma trận nhân sự kiện bất thường kéo dài vài tuần."""
    m = np.ones(shape)
    starts = np.argwhere(rng.random(shape) < p)
    for idx in starts:
        *lead, t = idx
        d = rng.integers(dur_lo, dur_hi + 1)
        m[(*lead, slice(t, t + d))] *= rng.uniform(factor_lo, factor_hi)
    return m


def simulate(cfg: dict, catalog: dict[str, pd.DataFrame]) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(cfg["run"]["seed"])
    H = cfg["calendar"]["n_history_weeks"]
    W = H + cfg["calendar"]["simulate_extra_weeks"]
    cal = calendar_frame(W)
    woy = cal.week_of_year.to_numpy()
    wtt = cal.weeks_to_tet.to_numpy()
    hol = cal.is_holiday_week.to_numpy()

    vendors = catalog["dim_vendors"].copy().reset_index(drop=True)
    products = catalog["dim_products"].query("in_forecast_scope").copy().reset_index(drop=True)
    nV, nP = len(vendors), len(products)
    regions = list(DELIVERY_REGIONS)

    # ------------------------------------------------------------------ đặc điểm Vendor
    vendors["scale"] = np.exp(rng.normal(0, 0.45, nV)) * vendors.business_type.map(BT_MULT).to_numpy()
    onboard = np.full(nV, -40)
    perm = rng.permutation(nV)
    onboard[perm[:3]] = rng.integers(148, 154, 3)    # Vendor rất mới (cold start)
    onboard[perm[3:7]] = rng.integers(122, 144, 4)   # Vendor mới, ít lịch sử
    onboard[perm[7:15]] = rng.integers(30, 110, 8)   # gia nhập giữa kỳ
    vendors["onboard_week"] = onboard
    vendors["growth"] = rng.normal(0.12, 0.15, nV)
    vendors["plan_cover"] = np.exp(rng.normal(np.log(1.22), 0.12, nV))
    vendors["reliability"] = np.clip(np.exp(rng.normal(0, 0.13, nV)), 0.6, 1.25)
    vendors["fail_mult"] = rng.gamma(2.0, 0.5, nV)
    vendors["punctual"] = rng.beta(6, 2, nV)
    vendors["has_unplanned"] = rng.random(nV) < 0.3
    conf_mix = rng.dirichlet([5, 3.5, 1.5], nV)
    delay_mix = np.vstack([rng.dirichlet(DELAY_BASE * 20) for _ in range(nV)])
    vidx = {v: i for i, v in enumerate(vendors.vendor_id)}
    products["v"] = products.vendor_id.map(vidx)
    prof = products.category_slug.map(CATEGORY_PROFILES)
    products["moq_kg"] = products.minimum_order_quantity * products.kg_per_sale_unit

    # ------------------------------------------------------------------ phạm vi phục vụ (Vendor x nhóm x khu vực)
    sa_rows = []
    for i, v in vendors.iterrows():
        home = v.home_region
        for c in sorted(products.loc[products.v == i, "category_slug"].unique()):
            per = CATEGORY_PROFILES[c]["perishable"]
            for r in regions:
                if r == home:
                    p = 1.0
                elif r in REGION_ADJACENT[home]:
                    p = 0.45 if per else 0.7
                else:
                    p = 0.1 if per else 0.45
                if v.business_type in ("ENTERPRISE", "COOPERATIVE"):
                    p = min(1.0, p * 1.25)
                if rng.random() < p:
                    start = int(v.onboard_week)
                    if r != home and max(start, 0) + 20 < 150 and rng.random() < 0.2:
                        start = int(rng.integers(max(start, 0) + 20, 150))
                    sa_rows.append(dict(vendor_id=v.vendor_id, category_slug=c, delivery_region=r,
                                        valid_from_week=start, is_home_region=r == home,
                                        region_mult=1.0 if r == home else rng.uniform(0.3, 0.7)))
    service = pd.DataFrame(sa_rows)

    # chuỗi sản phẩm x khu vực
    sp = products[["product_id", "vendor_id", "category_slug", "v"]].reset_index().rename(columns={"index": "p"})
    sp = sp.merge(service, on=["vendor_id", "category_slug"]).reset_index(drop=True)
    nS = len(sp)
    sp_p = sp.p.to_numpy()
    sp_v = sp.v.to_numpy()

    # ------------------------------------------------------------------ giá bán (lịch sử thay đổi giá)
    t_all = np.arange(W)
    price = np.zeros((nP, W))
    price_rows = []
    for p in range(nP):
        c = products.category_slug[p]
        pf = CATEGORY_PROFILES[c]
        base = products.base_unit_price_vnd[p]
        seas = np.exp(-pf["price_amp"] * np.cos(2 * np.pi * (woy - pf["supply_peak"]) / 52.18))
        infl = np.exp(0.03 * t_all / 52)
        cur = base
        price_rows.append((p, 0, 0, int(base)))
        for t in range(W):
            if t > 0 and rng.random() < 1 / 8:
                new = base * seas[t] * infl[t] * np.exp(rng.normal(0, 0.05))
                new = int(max(500, round(new / 500) * 500))
                if new != cur:
                    created = t - 1 if rng.random() < 0.3 else t
                    price_rows.append((p, t, created, new))
                    cur = new
            price[p, t] = cur
    price_hist = pd.DataFrame(price_rows, columns=["p", "effective_week", "created_week", "unit_price_vnd"])

    # ------------------------------------------------------------------ cường độ nhu cầu tiềm ẩn
    cat_list = sorted(products.category_slug.unique())
    cidx = {c: i for i, c in enumerate(cat_list)}
    sp_c = sp.category_slug.map(cidx).to_numpy()
    ridx = {r: i for i, r in enumerate(regions)}
    sp_r = sp.delivery_region.map(ridx).to_numpy()

    season = np.zeros((len(cat_list), W))
    tet = np.ones((len(cat_list), W))
    for c, i in cidx.items():
        pf = CATEGORY_PROFILES[c]
        season[i] = np.exp(pf["demand_amp"] * np.cos(2 * np.pi * (woy - pf["demand_peak"]) / 52.18))
        u = pf["tet_uplift"]
        shape = {4: 1 + 0.3 * u, 3: 1 + 0.6 * u, 2: 1 + 1.0 * u, 1: 1 + 0.8 * u, 0: 0.45, -1: 0.75}
        tet[i] = np.array([shape.get(int(x), 1.0) for x in wtt])
    holf = np.where(hol == 1, 0.88, 1.0)

    popularity = np.exp(rng.normal(0, 0.35, nP))
    base_sp = (products.current_stock.to_numpy()[sp_p] * 0.5 * popularity[sp_p]
               * vendors.scale.to_numpy()[sp_v] * sp.delivery_region.map(REGION_MARKET).to_numpy()
               * sp.region_mult.to_numpy())
    trend = np.exp(vendors.growth.to_numpy()[:, None] * t_all[None, :] / 52)
    start_sp = sp.valid_from_week.to_numpy()
    ramp = np.where(t_all[None, :] >= start_sp[:, None],
                    1 - np.exp(-(t_all[None, :] - start_sp[:, None] + 1) / 6), 0.0)
    elast = products.category_slug.map(lambda c: CATEGORY_PROFILES[c]["elasticity"]).to_numpy()
    price_eff = (price / products.base_unit_price_vnd.to_numpy()[:, None]) ** elast[:, None]

    lam_det = (base_sp[:, None] * season[sp_c] * tet[sp_c] * holf[None, :] * trend[sp_v]
               * ramp * price_eff[sp_p])
    noise_sp = np.exp(_ar1(rng, (nS, W), 0.6, 0.13))
    common_cr = np.exp(_ar1(rng, (len(cat_list), len(regions), W), 0.7, 0.06))
    vendor_dip = _events(rng, (nV, W), 0.004, 2, 5, 0.3, 0.45)
    spikes = np.where(rng.random((nS, W)) < 0.012, rng.uniform(2, 4, (nS, W)), 1.0)
    lam = lam_det * noise_sp * common_cr[sp_c, sp_r] * vendor_dip[sp_v] * spikes

    # kích thước đơn hàng (kg), luôn >= MOQ
    moq = products.moq_kg.to_numpy()
    size_mult = rng.uniform(0.8, 2.5, nP)
    e_size = moq * (1 + size_mult * np.exp(0.18))
    adv_share = (products.category_slug.map(lambda c: CATEGORY_PROFILES[c]["advance_share"]).to_numpy()
                 * np.where(products.preorder_enabled.to_numpy(), 1.0, 0.4))
    rec_share = products.category_slug.map(
        lambda c: 0.5 if c in ("rice-grains", "dried-agricultural-products", "agricultural-byproducts") else 0.25
    ).to_numpy()

    # ------------------------------------------------------------------ cung ứng: lịch khai báo kế hoạch
    E_p = np.zeros((nP, W))
    np.add.at(E_p, sp_p, lam_det)  # nhu cầu kỳ vọng Vendor tự ước (không biết cú sốc)
    prov_list = sorted(vendors.warehouse_province.unique())
    pidx = {p: i for i, p in enumerate(prov_list)}
    v_prov = vendors.warehouse_province.map(pidx).to_numpy()
    supply_shock = np.exp(_ar1(rng, (len(cat_list), len(prov_list), W + 8), 0.6, 0.08))
    supply_shock *= _events(rng, (len(cat_list), len(prov_list), W + 8), 0.008, 2, 3, 0.45, 0.65)
    tet_weeks = set(cal.loc[cal.is_tet_week == 1, "week_index"])

    schedule = []  # (created_week, p, planned_week, cadence)
    for p in range(nP):
        c = products.category_slug[p]
        L = CATEGORY_PROFILES[c]["cadence"]
        v = products.v[p]
        first = max(1, int(vendors.onboard_week[v]) + 1)
        off = int(rng.integers(L))
        for w in range(first + off, W, L):
            if rng.random() < 0.05:
                continue  # Vendor không khai báo kế hoạch cho chu kỳ này
            lead = int(rng.integers(1, 3)) if L == 1 else int(rng.integers(2, 7))
            created = max(w - lead, int(vendors.onboard_week[v]) if vendors.onboard_week[v] > 0 else w - lead)
            schedule.append((created, p, w, L))
    schedule.sort()
    sched_by_week: dict[int, list] = {}
    for s in schedule:
        sched_by_week.setdefault(s[0], []).append(s)

    receipts = np.zeros((nP, W + 8))
    plan_versions, receipt_rows = [], []
    plan_id = 0
    onhand = np.where(vendors.onboard_week.to_numpy()[products.v] <= 0, products.current_stock.to_numpy(), 0.0)
    onhand = onhand * products.kg_per_sale_unit.to_numpy()
    carry = products.category_slug.map(lambda c: CATEGORY_PROFILES[c]["carry_rate"]).to_numpy()
    storable = ~products.category_slug.map(lambda c: CATEGORY_PROFILES[c]["perishable"]).to_numpy()

    def create_plans(t: int):
        nonlocal plan_id
        for created, p, w, L in sched_by_week.get(t, []):
            c = products.category_slug[p]
            pf = CATEGORY_PROFILES[c]
            v = products.v[p]
            if pf["perishable"]:
                need = E_p[p, w:w + L].sum()
            else:
                lo, hi = max(0, w - 26), min(W, w + 26)
                g = np.exp(pf["supply_amp"] * np.cos(2 * np.pi * (woy[min(w, W - 1)] - pf["supply_peak"]) / 52.18))
                need = L * E_p[p, lo:hi].mean() * g / np.i0(pf["supply_amp"])
            target_w = 8.0 if storable[p] else 0.5
            excess = (onhand[p] if t >= 0 else 0.0) - target_w * E_p[p, max(t, 0)]
            safety = 1.12 if pf["perishable"] else 1.0  # dự phòng hư hao/lệch thời gian của hàng tươi
            raw = need * vendors.plan_cover[v] * safety * np.exp(rng.normal(0, 0.1))
            qty = np.clip(raw - 0.3 * excess, 0.4 * raw, 1.8 * raw)
            qty = max(moq[p], round(qty / 10) * 10)
            if need <= 0:
                continue
            conf = PLAN_CONFIDENCE[rng.choice(3, p=conf_mix[v])]
            pid = plan_id
            plan_id += 1
            plan_versions.append((pid, 1, p, created, w, qty, conf, "ACTIVE"))
            final_w, final_q, last_change = w, qty, created
            if w >= created + 2 and rng.random() < 0.25:  # điều chỉnh kế hoạch
                r = int(rng.integers(created + 1, w + 1))
                final_q = max(moq[p], round(qty * np.exp(rng.normal(-0.03, 0.15)) / 10) * 10)
                if rng.random() < 0.3:
                    final_w = w + int(rng.choice([1, 2]))
                plan_versions.append((pid, 2, p, r, final_w, final_q, conf, "ACTIVE"))
                last_change = r
            if rng.random() < 0.04:  # hủy kế hoạch
                cr = int(rng.integers(last_change + 1, final_w + 2))
                plan_versions.append((pid, len([x for x in plan_versions[-2:] if x[0] == pid]) + 1,
                                      p, cr, final_w, 0.0, conf, "CANCELLED"))
                continue
            # thực hiện
            if rng.random() < min(0.3, pf["p_fail"] * vendors.fail_mult[v]):
                continue
            ratio = (CONF_MEAN[conf] * pf["ratio_mult"] * vendors.reliability[v]
                     * supply_shock[cidx[c], v_prov[v], min(final_w, W + 7)] * np.exp(rng.normal(0, 0.12)))
            ratio = float(np.clip(ratio, 0, 1.5))
            punct = 1 - (1 - vendors.punctual[v]) * (0.6 if pf["perishable"] else 1.0)
            if rng.random() < punct:
                d = 0
            else:
                d = int(rng.choice(DELAY_OFFSETS, p=delay_mix[v]))
            if any(abs(final_w + d - tw) <= 1 for tw in tet_weeks) and rng.random() < 0.5:
                d += 1  # ách tắc vận chuyển quanh Tết
            rw = max(final_w + d, last_change)
            q = final_q * ratio
            parts = [(rw, q)] if rng.random() > 0.2 else [(rw, 0.6 * q), (rw + 1, 0.4 * q)]
            for wk, qq in parts:
                qq = round(qq, 1)
                if qq > 0 and wk < W + 8:
                    receipts[p, wk] += qq
                    receipt_rows.append((pid, p, wk, qq, "PLANNED"))

    # ------------------------------------------------------------------ vòng lặp tuần
    t_min = min(s[0] for s in schedule)
    for t in range(t_min, 0):
        create_plans(t)

    orders = []  # (s, target, created, qty, type, cancelled_week)
    dem = {k: np.zeros((nS, W)) for k in ("requested", "fulfilled", "rejected", "n_orders")}
    stockout_sp = np.zeros((nS, W), dtype=bool)
    inv_rows = np.zeros((nP, W, 5))  # opening, receipts, sold, spoilage, closing
    stockout_prev = np.zeros(nP, dtype=bool)
    has_unpl = vendors.has_unplanned.to_numpy()[products.v]
    v_onb = vendors.onboard_week.to_numpy()[products.v]

    for t in range(W):
        create_plans(t)
        # hàng nhập không theo kế hoạch
        unpl = has_unpl & (t > v_onb) & (rng.random(nP) < 0.08)
        for p in np.flatnonzero(unpl):
            qq = round(max(10.0, E_p[p, t] * np.exp(rng.normal(0, 0.5))) / 10) * 10
            receipts[p, t] += qq
            receipt_rows.append((-1, p, t, float(qq), "UNPLANNED"))
        onhand = np.where(v_onb == t, products.current_stock.to_numpy() * 0.3, onhand)

        censor = np.where(stockout_prev[sp_p], 0.55, 1.0)
        lam_n = lam[:, t] / e_size[sp_p]
        g = rng.gamma(8.0, 1 / 8.0, nS)
        n_adv = rng.poisson(lam_n * adv_share[sp_p] * g)
        n_spot = rng.poisson(lam_n * (1 - adv_share[sp_p]) * g * censor)
        n_can = rng.poisson(0.07 * n_adv)
        req_adv = np.zeros(nS)
        req_spot = np.zeros(nS)
        for kind, counts in (("adv", n_adv), ("spot", n_spot), ("can", n_can)):
            s_idx = np.repeat(np.arange(nS), counts)
            if len(s_idx) == 0:
                continue
            pp = sp_p[s_idx]
            q = np.round(moq[pp] * (1 + size_mult[pp] * np.exp(rng.normal(0, 0.6, len(s_idx)))), 0)
            q = np.maximum(q, np.ceil(moq[pp]))
            if kind == "spot":
                lead = np.zeros(len(s_idx), dtype=int)
                typ = np.full(len(s_idx), "IN_STOCK", dtype=object)
            else:
                lead = rng.choice(ADV_LEADS, len(s_idx), p=ADV_LEAD_P)
                pre = products.preorder_enabled.to_numpy()[pp]
                rec = (rng.random(len(s_idx)) < rec_share[pp]) | ~pre
                typ = np.where(rec, "RECURRING", "PREORDER").astype(object)
            created = t - lead
            if kind == "can":
                cw = np.array([rng.integers(c0, t) if c0 < t else t - 1 for c0 in created])
            else:
                cw = np.full(len(s_idx), -9999)
            orders.append(np.rec.fromarrays([s_idx, np.full(len(s_idx), t), created, q, typ, cw],
                                            names="s,target,created,qty,otype,cancelled"))
            if kind == "adv":
                np.add.at(req_adv, s_idx, q)
            elif kind == "spot":
                np.add.at(req_spot, s_idx, q)
            if kind != "can":
                np.add.at(dem["n_orders"][:, t], s_idx, 1)
        # đáp ứng ở cấp sản phẩm: ưu tiên đơn đã cam kết, phần còn lại cho đơn giao ngay
        avail = onhand + receipts[:, t]
        adv_p = np.bincount(sp_p, req_adv, nP)
        spot_p = np.bincount(sp_p, req_spot, nP)
        sold_adv_p = np.minimum(adv_p, avail)
        sold_spot_p = np.minimum(spot_p, avail - sold_adv_p)
        fa = np.divide(sold_adv_p, adv_p, out=np.ones(nP), where=adv_p > 0)
        fs = np.divide(sold_spot_p, spot_p, out=np.ones(nP), where=spot_p > 0)
        sold_sp = req_adv * fa[sp_p] + req_spot * fs[sp_p]
        dem["requested"][:, t] = req_adv + req_spot
        dem["fulfilled"][:, t] = sold_sp
        dem["rejected"][:, t] = req_adv + req_spot - sold_sp
        sold_p = sold_adv_p + sold_spot_p
        left = avail - sold_p
        closing = left * carry
        inv_rows[:, t] = np.c_[onhand, receipts[:, t], sold_p, left - closing, closing]
        rej_p = np.bincount(sp_p, dem["rejected"][:, t], nP)
        stockout_prev = rej_p > 1e-6  # Buyer thấy trạng thái hết hàng khi đơn bị từ chối
        stockout_sp[:, t] = rej_p[sp_p] > 1e-6
        onhand = closing

    # ------------------------------------------------------------------ đóng gói bảng & cắt theo thời điểm biết
    last = H - 1
    pid_col = products.product_id.to_numpy()
    vid_col = products.vendor_id.to_numpy()
    cat_col = products.category_slug.to_numpy()

    o = np.concatenate(orders)
    ob = pd.DataFrame(dict(s=o["s"], target_week=o["target"], created_week=o["created"], qty_kg=o["qty"],
                           order_type=o["otype"], cancelled_week=o["cancelled"]))
    ob = ob[ob.created_week <= last].copy()
    ob["status"] = np.where((ob.cancelled_week > -9000) & (ob.cancelled_week <= last), "CANCELLED", "ACTIVE")
    ob.loc[ob.status == "ACTIVE", "cancelled_week"] = -9999
    ob = (ob.groupby(["s", "created_week", "target_week", "order_type", "status", "cancelled_week"], as_index=False)
            .agg(qty_kg=("qty_kg", "sum"), n_orders=("qty_kg", "size")))
    ob["product_id"] = pid_col[sp_p[ob.s]]
    ob["vendor_id"] = sp.vendor_id.to_numpy()[ob.s]
    ob["category_slug"] = sp.category_slug.to_numpy()[ob.s]
    ob["delivery_region"] = sp.delivery_region.to_numpy()[ob.s]
    ob["cancelled_week"] = ob.cancelled_week.astype("Int64").where(ob.status == "CANCELLED")
    ob = ob.drop(columns="s")
    ob.insert(0, "order_bucket_id", np.arange(len(ob)))

    weeks = np.arange(H)
    fact = pd.DataFrame({
        "week_index": np.tile(weeks, nS),
        "product_id": np.repeat(pid_col[sp_p], H),
        "vendor_id": np.repeat(sp.vendor_id.to_numpy(), H),
        "category_slug": np.repeat(sp.category_slug.to_numpy(), H),
        "delivery_region": np.repeat(sp.delivery_region.to_numpy(), H),
        "requested_qty_kg": dem["requested"][:, :H].ravel(),
        "fulfilled_qty_kg": dem["fulfilled"][:, :H].ravel(),
        "rejected_qty_kg": dem["rejected"][:, :H].ravel(),
        "n_orders": dem["n_orders"][:, :H].ravel().astype(int),
        "stockout_flag": stockout_sp[:, :H].ravel(),
        "unit_price_vnd": np.repeat(price[sp_p, :H], 1, axis=0).ravel(),
    })
    active = (np.tile(weeks, nS) >= np.repeat(np.maximum(start_sp, 0), H))
    fact = fact[active].reset_index(drop=True)
    fact.insert(1, "week_start", week_start(fact.week_index.to_numpy()).date)
    for col in ("requested_qty_kg", "fulfilled_qty_kg", "rejected_qty_kg"):
        fact[col] = fact[col].round(3)

    inv = pd.DataFrame({
        "product_id": np.repeat(pid_col, H), "vendor_id": np.repeat(vid_col, H),
        "category_slug": np.repeat(cat_col, H), "week_index": np.tile(weeks, nP),
        "opening_on_hand_kg": inv_rows[:, :H, 0].ravel(), "receipts_kg": inv_rows[:, :H, 1].ravel(),
        "sold_kg": inv_rows[:, :H, 2].ravel(), "spoilage_kg": inv_rows[:, :H, 3].ravel(),
        "closing_on_hand_kg": inv_rows[:, :H, 4].ravel(),
    })
    inv = inv[inv.week_index >= np.maximum(v_onb, 0).repeat(H)].reset_index(drop=True)
    num = inv.columns[inv.columns.str.endswith("_kg")]
    inv[num] = inv[num].round(3)

    pv = pd.DataFrame(plan_versions, columns=["plan_id", "version", "p", "created_week", "planned_week",
                                              "planned_qty_kg", "confidence", "status"])
    pv = pv[pv.created_week <= last].copy()
    pv["product_id"] = pid_col[pv.p]
    pv["vendor_id"] = vid_col[pv.p]
    pv["category_slug"] = cat_col[pv.p]
    pv = pv.drop(columns="p").sort_values(["plan_id", "version"]).reset_index(drop=True)
    pv["version"] = pv.groupby("plan_id").cumcount() + 1

    rc = pd.DataFrame(receipt_rows, columns=["plan_id", "p", "receipt_week", "qty_kg", "source"])
    rc = rc[(rc.receipt_week <= last) & (rc.receipt_week >= 0)].copy()
    rc["product_id"] = pid_col[rc.p]
    rc["vendor_id"] = vid_col[rc.p]
    rc["category_slug"] = cat_col[rc.p]
    rc["plan_id"] = rc.plan_id.astype("Int64").where(rc.plan_id >= 0)
    rc = rc.drop(columns="p").sort_values(["receipt_week", "product_id"]).reset_index(drop=True)
    rc.insert(0, "receipt_id", np.arange(len(rc)))

    ph = price_hist[price_hist.created_week <= last].copy()
    ph["product_id"] = pid_col[ph.p]
    ph = ph.drop(columns="p")

    vendors_out = vendors[["vendor_id", "source_vendor_id", "vendor_email", "display_name", "legal_name",
                           "business_type", "warehouse_province", "home_region", "onboard_week"]].copy()
    vendors_out["onboard_week"] = vendors_out.onboard_week.clip(lower=0)
    vendors_out["is_active_platform"] = vendors.onboard_week.to_numpy() <= last
    service_out = service.drop(columns="region_mult").copy()
    service_out["valid_from_week"] = service_out.valid_from_week.clip(lower=0)

    return dict(
        dim_vendors=vendors_out,
        dim_products=catalog["dim_products"],
        dim_categories=catalog["dim_categories"],
        dim_calendar=cal[cal.week_index < H + 8].copy(),
        vendor_service_areas=service_out,
        fact_order_book=ob,
        fact_demand_weekly=fact,
        fact_inventory_weekly=inv,
        fact_price_history=ph,
        fact_supply_plan_versions=pv,
        fact_supply_receipts=rc,
    )
