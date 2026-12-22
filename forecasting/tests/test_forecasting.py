"""Kiểm thử đơn vị (unittest, thư viện chuẩn). Chạy: python -m unittest discover -s tests -v"""
import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from kaggri_forecast import demand_model as dm  # noqa: E402
from kaggri_forecast import supply_model as sm  # noqa: E402
from kaggri_forecast.catalog import load_catalog  # noqa: E402
from kaggri_forecast.config import load_config  # noqa: E402
from kaggri_forecast.data_io import save_tables  # noqa: E402
from kaggri_forecast.demand_features import build_features  # noqa: E402
from kaggri_forecast.kaggri_adapter import orders_to_order_book  # noqa: E402
from kaggri_forecast.metrics import score_frame  # noqa: E402
from kaggri_forecast.panel import build_demand_panel, committed_matrix  # noqa: E402
from kaggri_forecast.simulate import simulate  # noqa: E402
from kaggri_forecast.validation import check_data, check_no_feature_leakage  # noqa: E402


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = load_config(ROOT / "configs" / "quick.toml")
        cls.cat = load_catalog(cls.cfg["run"]["seed_data_dir"])
        cls.t = simulate(cls.cfg, cls.cat)
        cls.panel = build_demand_panel(cls.t, cls.cfg["calendar"]["n_history_weeks"])


class TestData(Base):
    def test_all_data_checks_pass(self):
        for c in check_data(self.t, 156):
            self.assertTrue(c["passed"], c)

    def test_deterministic_with_seed(self):
        t2 = simulate(self.cfg, self.cat)
        pd.testing.assert_frame_equal(self.t["fact_order_book"], t2["fact_order_book"])
        pd.testing.assert_frame_equal(self.t["fact_supply_receipts"], t2["fact_supply_receipts"])

    def test_ids_compatible_with_kaggri_seed(self):
        prods = self.cat["dim_products"]
        self.assertTrue(set(self.t["fact_demand_weekly"].product_id) <= set(prods.product_id))
        self.assertTrue(prods.import_key.str.startswith("collected-demo:").all())
        self.assertEqual(int(prods.in_forecast_scope.sum()), int((prods.sale_unit == "KG").sum()))

    def test_save_does_not_touch_seed(self, tmp=ROOT / "data" / "_unittest"):
        before = (ROOT.parent / "seed-data" / "prepared" / "products.json").stat().st_mtime
        save_tables({"dim_x": pd.DataFrame({"a": [1]})}, tmp)
        self.assertEqual(before, (ROOT.parent / "seed-data" / "prepared" / "products.json").stat().st_mtime)


class TestLeakage(Base):
    def test_features_ignore_future(self):
        for T in (60, 144, 156):
            self.assertTrue(check_no_feature_leakage(self.panel, self.cfg, T)["passed"], T)

    def test_committed_as_of_origin(self):
        ob = pd.DataFrame({"created_week": [2, 5, 3], "target_week": [6, 6, 6], "cancelled_week": [pd.NA, pd.NA, 4],
                           "qty_kg": [10.0, 7.0, 3.0]})
        C = committed_matrix(ob, np.zeros(3, int), 1, 10)
        # mốc T=4 (biết tới tuần 3): đơn tạo tuần 2 và đơn tạo tuần 3 (hủy ở tuần 4 -> chưa biết) => 13
        self.assertEqual(C[0, 4, 6 - 4], 13.0)
        # mốc T=6: đơn hủy tuần 4 đã biết; đơn tạo tuần 5 đã biết => 17
        self.assertEqual(C[0, 6, 0], 17.0)

    def test_supply_uses_only_known_plan_versions(self):
        pv = pd.DataFrame({"plan_id": [1, 1], "version": [1, 2], "created_week": [10, 20], "planned_week": [25, 27],
                           "planned_qty_kg": [100.0, 50.0], "status": ["ACTIVE", "ACTIVE"]})
        self.assertEqual(sm.latest_versions(pv, 15).planned_qty_kg.item(), 100.0)
        self.assertEqual(sm.latest_versions(pv, 21).planned_qty_kg.item(), 50.0)


class TestModels(Base):
    def test_quantiles_ordered_nonnegative(self):
        F = build_features(self.panel, list(range(100, 141)), self.cfg)
        cats = dm.categories_of(F)
        cfg = dict(self.cfg, demand=dict(self.cfg["demand"], max_boost_round=50))
        tr, va = dm.trainable(F[F.target_week < 128]), dm.trainable(F[F.origin.between(128, 136)])
        m, best = dm.fit_with_early_stopping(tr, va, cfg, cats)
        p = dm.conformal_apply(va, dm.predict(m, va, cats), dm.conformal_fit(va, dm.predict(m, va, cats)))
        self.assertTrue((p.p10 >= 0).all() and (p.p10 <= p.p50).all() and (p.p50 <= p.p90).all())

    def test_supply_forecast_valid(self):
        vc = self.panel.vc
        pv, rc = self.t["fact_supply_plan_versions"], self.t["fact_supply_receipts"]
        cfg = dict(self.cfg, supply=dict(self.cfg["supply"], n_sims=100))
        est = sm.estimate(pv, rc, vc, 150, cfg)
        f, sims = sm.forecast(pv, rc, vc, 150, cfg, est, np.random.default_rng(0))
        self.assertTrue((f.p10 <= f.p50).all() and (f.p50 <= f.p90).all() and (f.p10 >= 0).all())
        self.assertEqual(sims.shape, (len(vc), 4, 100))
        self.assertTrue(((est["p0"] >= 0) & (est["p0"] <= 1)).all())
        self.assertTrue(np.allclose(est["pi"].sum(1), 1))

    def test_metrics_wape_zero_denominator(self):
        d = pd.DataFrame({"y": [0.0, 0.0], "p10": [0, 0], "p50": [1, 0], "p90": [2, 1]})
        self.assertIsNone(score_frame(d)["WAPE"])


class TestAdapter(unittest.TestCase):
    def test_orders_to_order_book(self):
        ts = pd.Timestamp
        po = pd.DataFrame({"id": ["p1"], "checkoutType": ["PREORDER"],
                           "deliveryAddressSnapshot": [{"province": "Đà Nẵng"}]})
        vo = pd.DataFrame({"id": ["v1"], "parentOrderId": ["p1"], "vendorId": ["V"], "status": ["CONFIRMED"],
                           "createdAt": [ts("2026-11-02")], "estimatedReadyAt": [pd.NaT], "deliveredAt": [pd.NaT]})
        it = pd.DataFrame({"vendorOrderId": ["v1", "v1"], "productId": ["A", "B"], "publishedRevisionId": ["r1", "r2"],
                           "saleUnitSnapshot": ["KG", "BUNCH"], "quantity": [12.5, 3]})
        prod = pd.DataFrame({"id": ["A", "B"], "preorderLeadDays": [14, None]})
        rev = pd.DataFrame({"id": ["r1", "r2"], "categoryId": ["c", "c"]})
        ob = orders_to_order_book(po, vo, it, prod, rev)
        self.assertEqual(len(ob), 1)  # BUNCH bị loại (không quy đổi kg)
        r = ob.iloc[0]
        self.assertEqual(r.delivery_region, "MIEN_TRUNG")
        self.assertEqual(r.target_week - r.created_week, 2)
        self.assertEqual(r.qty_kg, 12.5)


if __name__ == "__main__":
    unittest.main()
