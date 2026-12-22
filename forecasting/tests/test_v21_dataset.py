"""Kiểm thử hồi quy và chống rò rỉ thời gian cho Kaggri Trade Data V2.1 (AI-01 MARKET & VENDOR)."""
from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

import pandas as pd

from kaggri_forecast.v21_dataset import (
    V21_N_WEEKS,
    V21_REGIONS,
    compute_commitments_as_of,
    generate_v21_dataset,
    lookup_external_price_as_of,
    parse_vn_date,
    target_date_at_checkout,
    vn_monday,
    week_index_from_vn_date,
)

ROOT = Path(__file__).resolve().parents[1]
EXPORT_DIR = ROOT / "data" / "v2_1_db_export"


class TestV21TimezoneAndAntiLeakage(unittest.TestCase):
    def test_preorder_target_uses_immutable_checkout_snapshot(self) -> None:
        created = date(2026, 12, 14)
        order = {
            "checkout_type": "PREORDER",
            "preorder_lead_days_snapshot": 14,
            "preorder_lead_days": 45,
            "estimated_ready_at_utc": "2027-03-01T00:00:00Z",
        }
        self.assertEqual(target_date_at_checkout(order, created), (date(2026, 12, 28), "PREORDER_LEAD_DAYS_SNAPSHOT"))
        self.assertEqual(
            target_date_at_checkout({**order, "preorder_lead_days": 1, "estimated_ready_at_utc": None}, created),
            target_date_at_checkout(order, created),
        )
        self.assertEqual(target_date_at_checkout({**order, "preorder_lead_days_snapshot": None}, created), (created, "CREATED_WEEK_FALLBACK"))

    def test_vn_timezone_sunday_boundary_and_pure_date(self) -> None:
        week0 = date(2023, 12, 25)
        # Chủ nhật 16:59:59 UTC = Chủ nhật 23:59:59 +07 -> vẫn thuộc tuần 155 (bắt đầu 2026-12-14)
        d_before = parse_vn_date("2026-12-20T16:59:59.000Z")
        self.assertEqual(d_before, date(2026, 12, 20))
        self.assertEqual(vn_monday(d_before), date(2026, 12, 14))
        self.assertEqual(week_index_from_vn_date(d_before, week0), 155)

        # Chủ nhật 17:00:00 UTC = Thứ Hai 00:00:00 +07 -> bước sang tuần 156 (bắt đầu 2026-12-21)
        d_after = parse_vn_date("2026-12-20T17:00:00.000Z")
        self.assertEqual(d_after, date(2026, 12, 21))
        self.assertEqual(vn_monday(d_after), date(2026, 12, 21))
        self.assertEqual(week_index_from_vn_date(d_after, week0), 156)

        # Ngày thuần YYYY-MM-DD giữ nguyên tuyệt đối, không dịch múi giờ
        d_pure = parse_vn_date("2026-12-21")
        self.assertEqual(d_pure, date(2026, 12, 21))
        self.assertEqual(week_index_from_vn_date(d_pure, week0), 156)

    def test_commitments_multi_vendor_multi_sku_and_anti_leakage(self) -> None:
        week0 = date(2023, 12, 25)
        origin_t = 156  # tuần 2026-12-21, h=1 -> target_week 156, h=2 -> target_week 157

        base_tx = pd.DataFrame(
            [
                # Đơn chung 1 parentOrder: Vendor A bán 50 kg (SKU1) + 70 kg (SKU2) = 120 kg, Vendor B bán 80 kg
                dict(parent_order_id="PO-1", vendor_id="V-A", product_id="P-1", sku="SKU-1", catalog_item_code="KGC-RIC-001", region_code="CENTRAL", created_week=154, target_week=156, cancelled_week=pd.NA, qty_kg=50.0, source_type="DEMO_TRANSACTION"),
                dict(parent_order_id="PO-1", vendor_id="V-A", product_id="P-2", sku="SKU-2", catalog_item_code="KGC-RIC-001", region_code="CENTRAL", created_week=154, target_week=156, cancelled_week=pd.NA, qty_kg=70.0, source_type="DEMO_TRANSACTION"),
                dict(parent_order_id="PO-1", vendor_id="V-B", product_id="P-3", sku="SKU-3", catalog_item_code="KGC-RIC-001", region_code="CENTRAL", created_week=154, target_week=156, cancelled_week=pd.NA, qty_kg=80.0, source_type="DEMO_TRANSACTION"),
                # Đặt trước bị hủy TRƯỚC T (tuần 155) -> KHÔNG tính vào cam kết tại T=156
                dict(parent_order_id="PO-2", vendor_id="V-A", product_id="P-1", sku="SKU-1", catalog_item_code="KGC-RIC-001", region_code="CENTRAL", created_week=153, target_week=156, cancelled_week=155, qty_kg=100.0, source_type="SIMULATED"),
                # Đặt trước bị hủy SAU T (tuần 157) -> TẠI MỐC T=156 vẫn ĐANG CAM KẾT (không rò rỉ tương lai!)
                dict(parent_order_id="PO-3", vendor_id="V-A", product_id="P-1", sku="SKU-1", catalog_item_code="KGC-RIC-001", region_code="CENTRAL", created_week=155, target_week=157, cancelled_week=157, qty_kg=40.0, source_type="SIMULATED"),
            ]
        )
        c_base = compute_commitments_as_of(base_tx, [origin_t], week0)

        # Kiểm tra gộp đa SKU cùng Vendor và đa Vendor -> MARKET
        va_h1 = c_base[(c_base["scope"] == "VENDOR") & (c_base["vendor_id"] == "V-A") & (c_base["horizon_h"] == 1)]
        vb_h1 = c_base[(c_base["scope"] == "VENDOR") & (c_base["vendor_id"] == "V-B") & (c_base["horizon_h"] == 1)]
        mk_h1 = c_base[(c_base["scope"] == "MARKET") & (c_base["horizon_h"] == 1)]
        self.assertEqual(len(va_h1), 1)
        self.assertAlmostEqual(float(va_h1["committed_qty_kg"].iloc[0]), 120.0)
        self.assertAlmostEqual(float(vb_h1["committed_qty_kg"].iloc[0]), 80.0)
        self.assertAlmostEqual(float(mk_h1["committed_qty_kg"].iloc[0]), 200.0)

        # PO-3 hủy ở tuần 157 (>= T) vẫn phải còn hiệu lực tại mốc T=156 (h=2 -> target 157)
        va_h2 = c_base[(c_base["scope"] == "VENDOR") & (c_base["vendor_id"] == "V-A") & (c_base["horizon_h"] == 2)]
        self.assertAlmostEqual(float(va_h2["committed_qty_kg"].iloc[0]), 40.0)

        # Xáo trộn tương lai: thêm giao dịch tạo tại tuần >= T, đổi ngày hủy sau T thành tuần 158, vẫn PHẢI giữ nguyên cam kết tại T=156!
        perturbed = pd.concat(
            [
                base_tx.assign(cancelled_week=base_tx["cancelled_week"].replace(157, 158)),
                pd.DataFrame(
                    [
                        dict(parent_order_id="PO-FUT", vendor_id="V-A", product_id="P-1", sku="SKU-1", catalog_item_code="KGC-RIC-001", region_code="CENTRAL", created_week=156, target_week=156, cancelled_week=pd.NA, qty_kg=999.0, source_type="DEMO_TRANSACTION"),
                    ]
                ),
            ],
            ignore_index=True,
        )
        c_pert = compute_commitments_as_of(perturbed, [origin_t], week0)
        pd.testing.assert_frame_equal(c_base, c_pert)

    def test_external_price_anti_leakage_and_provenance(self) -> None:
        week0 = date(2023, 12, 25)
        refs = [
            {
                "catalogItemCode": "KGC-VEG-001",
                "regionCode": "CENTRAL",
                "observedDate": "2026-01-15",
                "publishedDate": "2026-01-31",  # tuần 109 (bắt đầu 2026-01-26)
                "priceVnd": 35000,
            }
        ]
        pub_w = week_index_from_vn_date(date(2026, 1, 31), week0)
        # Trước tuần công bố: KHÔNG được rò rỉ giá tương lai!
        p_before, prov_before, direct_before = lookup_external_price_as_of(refs, "KGC-VEG-001", "CENTRAL", pub_w - 1, week0)
        self.assertIsNone(p_before)
        self.assertEqual(prov_before, "NONE")
        self.assertFalse(direct_before)

        # Đúng tuần công bố & đúng vùng: DIRECT_OBSERVATION (độc lập)
        p_exact, prov_exact, direct_exact = lookup_external_price_as_of(refs, "KGC-VEG-001", "CENTRAL", pub_w, week0)
        self.assertEqual(p_exact, 35000)
        self.assertEqual(prov_exact, "DIRECT_OBSERVATION")
        self.assertTrue(direct_exact)

        # Tuần sau đó cùng vùng: CARRIED_FORWARD (không đếm thành quan sát độc lập!)
        p_carry, prov_carry, direct_carry = lookup_external_price_as_of(refs, "KGC-VEG-001", "CENTRAL", pub_w + 1, week0)
        self.assertEqual(p_carry, 35000)
        self.assertEqual(prov_carry, "CARRIED_FORWARD")
        self.assertFalse(direct_carry)

        # Vùng khác: CROSS_REGION_PROXY (không đếm thành quan sát độc lập!)
        p_cross, prov_cross, direct_cross = lookup_external_price_as_of(refs, "KGC-VEG-001", "NORTH", pub_w, week0)
        self.assertEqual(p_cross, 35000)
        self.assertEqual(prov_cross, "CROSS_REGION_PROXY")
        self.assertFalse(direct_cross)


class TestV21GeneratedDataset(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not (EXPORT_DIR / "mapping_61.json").exists():
            raise unittest.SkipTest("Chưa xuất dữ liệu v2_1_db_export từ DB demo.")
        cls._tmp1 = tempfile.TemporaryDirectory()
        cls._tmp2 = tempfile.TemporaryDirectory()
        cls.out1 = Path(cls._tmp1.name)
        cls.out2 = Path(cls._tmp2.name)
        cls.m1 = generate_v21_dataset(EXPORT_DIR, cls.out1, origin_t_date="2026-12-21", seed=20261221)
        cls.m2 = generate_v21_dataset(EXPORT_DIR, cls.out2, origin_t_date="2026-12-21", seed=20261221)
        cls.dim_items = pd.read_csv(cls.out1 / "dim_items_61.csv")
        cls.fact_tx = pd.read_parquet(cls.out1 / "fact_transactions_v21.parquet")
        cls.fact_v = pd.read_parquet(cls.out1 / "fact_weekly_vendor_v21.parquet")
        cls.fact_m = pd.read_parquet(cls.out1 / "fact_weekly_market_v21.parquet")
        cls.fact_c = pd.read_parquet(cls.out1 / "fact_commitments_v21.parquet")
        cls.quarantine = pd.read_csv(cls.out1 / "quarantine_order_lines_v21.csv")

    @classmethod
    def tearDownClass(cls) -> None:
        for attr in ("_tmp1", "_tmp2"):
            if hasattr(cls, attr):
                getattr(cls, attr).cleanup()

    def test_determinism_two_runs_identical(self) -> None:
        self.assertTrue(self.m1["allChecksPassed"])
        self.assertEqual(self.m1["outputChecksums"], self.m2["outputChecksums"])

    def test_tea_commodity_item_level_eligibility_and_61_items(self) -> None:
        self.assertEqual(len(self.dim_items), 61)
        self.assertEqual(int(self.dim_items["forecast_eligible"].sum()), 54)
        self.assertTrue(bool(self.dim_items.loc[self.dim_items["catalog_item_code"] == "KGC-TEA-010", "forecast_eligible"].iloc[0]))
        self.assertFalse(bool(self.dim_items.loc[self.dim_items["catalog_item_code"] == "KGC-TEA-009", "forecast_eligible"].iloc[0]))

    def test_unmapped_region_quarantined_and_reconciled(self) -> None:
        # Không có UNMAPPED nào lọt vào 3 miền
        self.assertTrue(set(self.fact_tx["region_code"].unique()) <= set(V21_REGIONS))
        # Đơn dsfg phải bị cách ly riêng vào quarantine kèm số kg đối chiếu
        unmapped = self.quarantine[self.quarantine["quarantine_reason"] == "UNMAPPED_REGION"]
        self.assertGreaterEqual(len(unmapped), 1)
        self.assertAlmostEqual(float(unmapped["quantity"].sum()), self.m1["counts"]["quarantinedUnmappedRegionKg"])

    def test_delivery_evidence_not_fabricated(self) -> None:
        demo = self.fact_tx[self.fact_tx["source_type"] == "DEMO_TRANSACTION"]
        post_origin = pd.read_csv(self.out1 / "post_origin_demo_lines_v21.csv")
        combined_demo = pd.concat([demo, post_origin], ignore_index=True)
        no_ev = combined_demo[~combined_demo["has_delivery_evidence"].astype(bool)]
        self.assertGreater(len(no_ev), 0)
        self.assertTrue((no_ev["delivered_qty_kg"] == 0.0).all())
        self.assertTrue((no_ev["open_pending_qty_kg"] > 0.0).all())

    def test_dual_scope_exact_reconciliation_and_513_vendor_combos(self) -> None:
        self.assertEqual(self.m1["counts"]["marketSeries"], 162)
        self.assertEqual(self.m1["counts"]["marketWeeklyRows"], 25272)
        self.assertEqual(self.m1["counts"]["activeVendorItemRegionCombos"], 513)
        self.assertEqual(self.m1["reconciliation"]["demoVnWeekMismatches"], 0)
        self.assertLess(self.m1["reconciliation"]["maxVendorToMarketKgDiff"], 1e-6)
        self.assertLess(self.m1["reconciliation"]["maxVendorToMarketCommitmentDiff"], 1e-6)
        self.assertEqual(self.m1["reconciliation"]["vendorCellDemoSimOverlap"], 0)

    def test_vendor_history_states_and_forward_commitments(self) -> None:
        states = set(self.fact_v["activity_state"].unique())
        self.assertIn("NOT_YET_OPEN", states)
        self.assertIn("ACTIVE_ZERO_ORDER", states)
        self.assertIn("ACTIVE_WITH_ORDERS", states)
        self.assertIn("STOCKOUT", states)
        # Tuần chưa mở bán có ordered_qty_kg là NaN (không ép về 0)
        not_open = self.fact_v[self.fact_v["activity_state"] == "NOT_YET_OPEN"]
        self.assertTrue(not_open["ordered_qty_kg"].isna().all())
        # Có cam kết cho 4 tuần tương lai từ đơn đặt trước tạo trước T=156
        fwd = self.fact_c[self.fact_c["origin_week"] == V21_N_WEEKS]
        self.assertGreater(len(fwd), 0)
        self.assertTrue(set(fwd["horizon_h"].unique()) <= {1, 2, 3, 4})


if __name__ == "__main__":
    unittest.main()
