"""Kiểm thử hồi quy, chống rò rỉ và nghiệp vụ AI-01 (chế độ demand_v2)."""
from __future__ import annotations

import copy
import json
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

from kaggri_forecast.demand_v2 import (
    FEATURES_V2,
    build_demand_v2_features,
    build_demand_v2_panel,
    compute_vendor_inventory_reconciliation,
)
from kaggri_forecast.metrics import score_frame

ROOT = Path(__file__).resolve().parents[1]
V21_DIR = ROOT / "data" / "v2_1_156w"
OUT_DIR = ROOT / "outputs" / "ai01_demand_v2"


class TestDemandV2Pipeline(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (V21_DIR / "manifest_v21.json").exists():
            raise unittest.SkipTest("Chưa có dữ liệu v2_1_156w.")
        cls.panel = build_demand_v2_panel(V21_DIR)

    def test_commitments_available_for_unsaved_origins_and_match_saved(self) -> None:
        # Bảng cam kết V2.1 chỉ lưu 144, 148, 152, 156; demand_v2 phải tính được cho MỌI mốc huấn luyện/val (ví dụ T=130)
        c130_sum = float(self.panel.C[:, 130, :].sum())
        self.assertGreater(c130_sum, 0.0, "Cam kết tại mốc chưa lưu sẵn T=130 không được mặc định bằng 0.")

        # Đối chiếu chính xác 4 mốc sẵn có
        pre_c = pd.read_parquet(V21_DIR / "fact_commitments_v21.parquet")
        m_map = {
            (r.series_code, r.region_code): r.series_id
            for r in self.panel.series[
                (self.panel.series["scope"] == "MARKET")
                & (self.panel.series["level"] == "ITEM")
                & (self.panel.series["region_code"] != "ALL")
            ].itertuples(index=False)
        }
        pre_m = pre_c[pre_c["scope"] == "MARKET"]
        for r in pre_m.itertuples(index=False):
            sid = m_map[(r.catalog_item_code, r.region_code)]
            self.assertAlmostEqual(
                float(self.panel.C[sid, int(r.origin_week), int(r.horizon_h) - 1]),
                float(r.committed_qty_kg),
                places=3,
            )

    def test_no_future_feature_leakage_at_origin(self) -> None:
        origin = 148
        base = build_demand_v2_features(self.panel, [origin])
        p2 = copy.deepcopy(self.panel)
        rng = np.random.default_rng(42)
        # Xáo trộn mọi thông tin từ T=148 trở đi (Y, PRICE, STOCKOUT, UNMET, VENDORS_13W sau T, C sau T)
        p2.Y[:, origin:] = rng.uniform(0, 5e5, p2.Y[:, origin:].shape)
        p2.PRICE[:, origin:] *= 4.0
        p2.UNMET[:, origin:] = rng.uniform(0, 1e4, p2.UNMET[:, origin:].shape)
        p2.STOCKOUT[:, origin:] = ~p2.STOCKOUT[:, origin:]
        p2.VENDORS_13W_ALL[:, origin + 1:] = 99
        p2.VENDORS_13W_DEMO[:, origin + 1:] = 99
        p2.C[:, origin + 1:, :] *= 7.0

        pert = build_demand_v2_features(p2, [origin])
        for col in FEATURES_V2:
            a, b = base[col], pert[col]
            if pd.api.types.is_numeric_dtype(a):
                self.assertTrue(
                    np.allclose(a.to_numpy(float), b.to_numpy(float), equal_nan=True),
                    f"Feature leakage detected in column {col}",
                )
            else:
                self.assertTrue(a.equals(b), f"Feature leakage detected in categorical column {col}")

    def test_vendor_isolation_when_peer_vendor_changes(self) -> None:
        # Sửa dữ liệu của Vendor B trong cùng mã & vùng KHÔNG được làm thay đổi biến trễ/cam kết của Vendor A!
        origin = 148
        v_item_reg = self.panel.series[
            (self.panel.series["scope"] == "VENDOR")
            & (self.panel.series["level"] == "ITEM")
            & (self.panel.series["region_code"] == "CENTRAL")
        ]
        # Chọn 1 mã hàng có >= 2 Vendor ở CENTRAL
        counts = v_item_reg.groupby("catalog_item_code").size()
        shared_code = counts[counts >= 2].index[0]
        pair = v_item_reg[v_item_reg["catalog_item_code"] == shared_code].iloc[:2]
        sid_a = int(pair.iloc[0]["series_id"])
        sid_b = int(pair.iloc[1]["series_id"])

        f_base = build_demand_v2_features(self.panel, [origin])
        p2 = copy.deepcopy(self.panel)
        p2.Y[sid_b, :origin] *= 5.0
        p2.C[sid_b, origin, :] += 1000.0
        f_pert = build_demand_v2_features(p2, [origin])

        a_base = f_base[f_base["series_id"] == sid_a][["lag1", "rm4", "committed", "scale"]].reset_index(drop=True)
        a_pert = f_pert[f_pert["series_id"] == sid_a][["lag1", "rm4", "committed", "scale"]].reset_index(drop=True)
        pd.testing.assert_frame_equal(a_base, a_pert)

    def test_inventory_reconciliation_exact_formula_and_sim_guard(self) -> None:
        # Kịch bản mục 7 kế hoạch: C_demo = 120 kg, đã giữ = 100 kg, P50 = 200 kg, tồn vật lý = 190 kg
        # -> tồn khả dụng = 90 kg; cần 20 kg chưa giữ + 80 kg dự kiến thêm = 100 kg -> cảnh báo thiếu 10 kg đúng 1 lần!
        mock_panel = copy.deepcopy(self.panel)
        mock_panel.meta["inventory_snapshot"] = pd.DataFrame(
            [
                dict(
                    vendor_id="V-TEST",
                    catalog_item_code="KGC-RIC-001",
                    sku="SKU-1",
                    sale_unit="KG",
                    on_hand_qty=190.0,
                    reserved_qty=100.0,
                    available_qty=90.0,
                    active_reservation_qty=100.0,
                )
            ]
        )
        # 1) Dữ liệu thật (committed_demo=120, committed_sim=0) -> cảnh báo thiếu đúng 10 kg
        df_real = pd.DataFrame(
            [
                dict(
                    scope="VENDOR",
                    level="ITEM",
                    vendor_id="V-TEST",
                    catalog_item_code="KGC-RIC-001",
                    region_code="ALL",
                    h=1,
                    target_week=156,
                    target_week_start="2026-12-21",
                    committed_qty_kg=120.0,
                    committed_demo_qty_kg=120.0,
                    committed_sim_qty_kg=0.0,
                    p50=200.0,
                )
            ]
        )
        rec_real = compute_vendor_inventory_reconciliation(mock_panel, df_real)
        self.assertEqual(len(rec_real), 1)
        self.assertEqual(rec_real[0]["inventory_status"], "LOW_STOCK_WARNING")
        self.assertAlmostEqual(rec_real[0]["shortfall_kg"], 10.0, places=3)

        # 2) Cam kết mô phỏng (committed_demo=0, committed_sim=120) -> KHÔNG báo cảnh báo vận hành giả!
        df_sim = df_real.assign(committed_demo_qty_kg=0.0, committed_sim_qty_kg=120.0)
        rec_sim = compute_vendor_inventory_reconciliation(mock_panel, df_sim)
        self.assertEqual(rec_sim[0]["inventory_status"], "INSUFFICIENT_INVENTORY_DATA")
        self.assertIsNone(rec_sim[0]["shortfall_kg"])

    def test_wape_zero_denominator_returns_none(self) -> None:
        df_zero = pd.DataFrame({"y": [0.0, 0.0], "p10": [0.0, 0.0], "p50": [1.0, 2.0], "p90": [3.0, 4.0]})
        sc = score_frame(df_zero)
        self.assertIsNone(sc["WAPE"])
        self.assertIsNone(sc["Bias_pct"])

    def test_published_output_artifacts_valid(self) -> None:
        manifest_path = OUT_DIR / "run_manifest.json"
        if not manifest_path.exists():
            self.skipTest("Chưa chạy python -m kaggri_forecast.demand_v2.")
        m = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertTrue(m["allChecksPassed"])
        for scope, count_key in (("VENDOR", "vendorItemRegionKgRows"), ("MARKET", "marketItemRegionKgRows")):
            regional = self.panel.series[
                (self.panel.series["scope"] == scope) & (self.panel.series["level"] == "ITEM")
                & (self.panel.series["region_code"] != "ALL")
            ]
            self.assertEqual(m["counts"][count_key], len(regional) * 4)
        f4 = pd.read_parquet(OUT_DIR / "forecast_4w.parquet")
        valid = f4[f4["p50"].notna()]
        self.assertTrue((valid["p10"] <= valid["p50"] + 1e-9).all())
        self.assertTrue((valid["p50"] <= valid["p90"] + 1e-9).all())
        self.assertTrue((valid["p10"] >= -1e-9).all())
        # Kiểm tra 7 mã ngoài kg mang trạng thái UNSUPPORTED_UNIT với phân vị null
        unsup = f4[f4["status"] == "UNSUPPORTED_UNIT"]
        self.assertGreater(len(unsup), 0)
        self.assertTrue(unsup[["p10", "p50", "p90"]].isna().all().all())


if __name__ == "__main__":
    unittest.main()
