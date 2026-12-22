"""Đọc danh mục Vendor/sản phẩm/danh mục từ seed-data/prepared của Kaggri (chỉ đọc).

Định danh:
- vendor_id: UUID xác định (uuid5) sinh từ email tài khoản Vendor trong vendor-mapping.json.
  Khi tích hợp DB thật, khóa nối là users.email -> vendor_profiles.id.
- product_id: UUID xác định sinh từ products.import_key (cột ``importKey`` UNIQUE trong bảng products).
Do đó dataset thực nghiệm nối được với dữ liệu Kaggri qua (email, importKey) mà không cần ghi DB.
"""
from __future__ import annotations

import json
import re
import uuid
from pathlib import Path

import pandas as pd

from .domain import CATEGORY_NAMES, CATEGORY_PROFILES, province_to_region

NS = uuid.UUID("6f1c2a4e-9b7d-4c1e-8a35-0d6b5e2f7a10")  # namespace cố định cho thực nghiệm

# Hệ số quy đổi sang kg theo SaleUnit. Chỉ KG có quy đổi hợp lệ: schema Kaggri không lưu khối
# lượng tịnh của BOX/BUNCH/PIECE, packagingDescription là mô tả tự do -> không tự suy diễn.
KG_PER_SALE_UNIT = {"KG": 1.0}


def _uuid(kind: str, key: str) -> str:
    return str(uuid.uuid5(NS, f"kaggri:{kind}:{key}"))


def load_catalog(seed_dir: str | Path) -> dict[str, pd.DataFrame]:
    seed_dir = Path(seed_dir)
    products = json.loads((seed_dir / "products.json").read_text(encoding="utf-8"))
    vendors = json.loads((seed_dir / "vendors.json").read_text(encoding="utf-8"))
    mapping = json.loads((seed_dir / "vendor-mapping.json").read_text(encoding="utf-8"))
    categories = json.loads((seed_dir / "categories.json").read_text(encoding="utf-8"))

    vrows = []
    for v in vendors:
        draft = v["applicationDraft"]
        label = v["sourceVendorId"]
        email = mapping.get(label, v.get("email"))
        province = draft.get("province")
        vrows.append(
            dict(
                vendor_id=_uuid("vendor", email),
                source_vendor_id=label,
                vendor_email=email,
                display_name=re.sub(r"^\[DEMO\]\s*", "", draft.get("displayName") or label),
                legal_name=draft.get("legalName"),
                business_type=draft.get("businessType"),
                warehouse_province=province,  # proxy: VendorApplication.province (chưa có bảng kho hàng)
                home_region=province_to_region(province),
            )
        )
    dim_vendors = pd.DataFrame(vrows)
    label_to_vid = dict(zip(dim_vendors.source_vendor_id, dim_vendors.vendor_id))

    prows = []
    for p in products:
        unit = p["saleUnit"]
        kg = KG_PER_SALE_UNIT.get(unit)
        in_scope = kg is not None and p["categorySlug"] in CATEGORY_PROFILES
        prows.append(
            dict(
                product_id=_uuid("product", p["importKey"]),
                import_key=p["importKey"],
                source_product_id=p["attributes"].get("sourceProductId"),
                vendor_id=label_to_vid[p["vendorLabel"]],
                source_vendor_id=p["vendorLabel"],
                category_slug=p["categorySlug"],
                product_name=p["name"],
                sale_unit=unit,
                kg_per_sale_unit=kg,
                minimum_order_quantity=float(p["minimumOrderQuantity"]),
                base_unit_price_vnd=int(p["unitPriceVnd"]),
                current_stock=float(p["currentStock"]),
                preorder_enabled=bool(p["preorderEnabled"]),
                preorder_lead_days=p.get("preorderLeadDays"),
                shelf_life_description=p["attributes"].get("shelfLifeDescription"),
                packaging_description=p.get("packagingDescription"),
                in_forecast_scope=in_scope,
                exclusion_reason=None if in_scope else f"NO_KG_CONVERSION_FOR_{unit}",
            )
        )
    dim_products = pd.DataFrame(prows)

    dim_categories = pd.DataFrame(
        [
            dict(
                category_slug=c["slug"],
                category_name=c["name"],
                display_order=c["displayOrder"],
                perishable=CATEGORY_PROFILES.get(c["slug"], {}).get("perishable"),
                carry_rate=CATEGORY_PROFILES.get(c["slug"], {}).get("carry_rate"),
            )
            for c in categories
        ]
    )
    assert set(dim_categories.category_name) >= set(CATEGORY_NAMES[s] for s in dim_categories.category_slug)
    return dict(dim_vendors=dim_vendors, dim_products=dim_products, dim_categories=dim_categories)
