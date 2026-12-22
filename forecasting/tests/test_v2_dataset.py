"""Kiểm thử đơn vị cho bộ dữ liệu thực nghiệm Data V2 (61 mặt hàng, 54 kg x 156 tuần x 3 miền, chống rò rỉ)."""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import pandas as pd

from kaggri_forecast.v2_dataset import V2_N_WEEKS, V2_REGIONS, generate_v2_dataset, v2_week_index

ROOT = Path(__file__).resolve().parents[1]
EXPORT_DIR = ROOT / "data" / "v2_db_export"
V2_OUT_DIR = ROOT / "data" / "v2_156w"


class TestV2Dataset(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (EXPORT_DIR / "mapping_61.json").exists():
            raise unittest.SkipTest("Chưa xuất dữ liệu v2_db_export từ DB demo.")
        cls._tmp = tempfile.TemporaryDirectory()
        cls.out_dir = Path(cls._tmp.name)
        cls.manifest = generate_v2_dataset(EXPORT_DIR, cls.out_dir, seed=20261221)
        cls.dim_items = pd.read_csv(cls.out_dir / "dim_items_61.csv")
        cls.dim_products = pd.read_csv(cls.out_dir / "dim_products_v2.csv")
        cls.fact_weekly = pd.read_parquet(cls.out_dir / "fact_weekly_item_region_v2.parquet")
        cls.fact_tx = pd.read_parquet(cls.out_dir / "fact_transactions_v2.parquet")

    @classmethod
    def tearDownClass(cls) -> None:
        if hasattr(cls, "_tmp"):
            cls._tmp.cleanup()

    def test_61_items_mapping_and_54_kg_scope(self) -> None:
        self.assertEqual(len(self.dim_items), 61)
        self.assertEqual(int(self.dim_items["forecast_eligible"].sum()), 54)
        excluded = self.dim_items[~self.dim_items["forecast_eligible"]]
        self.assertEqual(len(excluded), 7)
        self.assertTrue((excluded["sale_unit"] != "KG").all())
        self.assertTrue((excluded["exclude_reason"].fillna("").str.len() > 0).all())

    def test_156_weeks_by_54_items_by_3_regions_complete(self) -> None:
        self.assertEqual(set(self.fact_weekly["region_code"].unique()), set(V2_REGIONS))
        self.assertEqual(self.fact_weekly["catalog_item_code"].nunique(), 54)
        self.assertEqual(self.fact_weekly["week_index"].nunique(), V2_N_WEEKS)
        self.assertEqual(len(self.fact_weekly), 54 * 3 * V2_N_WEEKS)
        self.assertTrue(self.manifest["allChecksPassed"])

    def test_source_separation_and_no_double_counting(self) -> None:
        overlap = self.fact_weekly[
            (self.fact_weekly["demo_qty_kg"] > 0) & (self.fact_weekly["sim_requested_qty_kg"] > 0)
        ]
        self.assertEqual(len(overlap), 0, "Không được cộng trùng giao dịch demo và mô phỏng cùng ô tuần/vùng.")
        self.assertTrue(
            set(self.fact_weekly["demand_source_type"].unique()) <= {"DEMO_TRANSACTION", "SIMULATED"}
        )
        self.assertTrue(
            set(self.fact_weekly["price_source_type"].unique())
            <= {"EXTERNAL_REFERENCE", "DEMO_TRANSACTION", "SIMULATED"}
        )
        self.assertIn("DEMO_TRANSACTION", set(self.fact_tx["source_type"].unique()))
        self.assertIn("SIMULATED", set(self.fact_tx["source_type"].unique()))

    def test_stockout_unmet_and_zero_order_distinction(self) -> None:
        fw = self.fact_weekly
        self.assertTrue((fw["total_fulfilled_qty_kg"] <= fw["total_requested_qty_kg"] + 1e-6).all())
        diff = (fw["total_requested_qty_kg"] - fw["total_fulfilled_qty_kg"] - fw["total_unmet_qty_kg"]).abs().max()
        self.assertLess(diff, 1e-3)
        self.assertTrue((fw["zero_order_flag"] == (fw["total_order_count"] == 0)).all())
        # Có cả tuần thiếu hàng (stockout) lẫn tuần 0 đơn để đánh giá mô hình
        self.assertGreater(int(fw["stockout_flag"].sum()), 0)
        self.assertGreater(int(fw["zero_order_flag"].sum()), 0)

    def test_temporal_anti_leakage_and_external_price_visibility(self) -> None:
        self.assertLessEqual(int(self.fact_weekly["week_index"].max()), V2_N_WEEKS - 1)
        self.assertLessEqual(int(self.fact_tx["created_week"].max()), V2_N_WEEKS - 1)
        self.assertLessEqual(int(self.fact_tx["target_week"].max()), V2_N_WEEKS - 1)
        self.assertTrue((self.fact_tx["created_week"] <= self.fact_tx["target_week"]).all())
        self.assertTrue((self.fact_tx["qty_kg"] + 1e-6 >= self.fact_tx["moq_kg"]).all())
        self.assertTrue(set(self.fact_tx["product_id"]).issubset(set(self.dim_products["product_id"])))

        # Kiểm tra giá tham chiếu ngoài KHÔNG bị rò rỉ về tuần trước ngày công bố sớm nhất
        refs = json.loads((EXPORT_DIR / "price_references.json").read_text(encoding="utf-8"))
        ext_refs = [r for r in refs if r.get("sourceType") == "EXTERNAL_REFERENCE"]
        if ext_refs:
            earliest_known = min(v2_week_index(r.get("publishedDate") or r["observedDate"]) for r in ext_refs)
            if earliest_known > 0:
                before_ext = self.fact_weekly[self.fact_weekly["week_index"] < earliest_known]
                self.assertEqual(
                    int((before_ext["price_source_type"] == "EXTERNAL_REFERENCE").sum()),
                    0,
                    "Giá tham chiếu bên ngoài không được xuất hiện trước ngày công bố.",
                )


if __name__ == "__main__":
    unittest.main()

