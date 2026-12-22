"""Bộ chuyển đổi dữ liệu vận hành Kaggri (bảng Prisma) sang định dạng huấn luyện chuẩn của phân hệ.

Dùng ở giai đoạn tích hợp: Backend xuất (read-only) các bảng dưới dạng DataFrame với tên cột camelCase
như Prisma Client trả về; hàm ở đây tạo ra cùng lược đồ với dữ liệu mô phỏng (fact_order_book,
fact_price_history, inventory snapshot), nên phần panel/mô hình không cần sửa.

Ánh xạ nghiệp vụ:
- khối lượng kg = OrderItem.quantity x hệ số kg của saleUnitSnapshot (chỉ KG có hệ số; đơn vị khác bị loại).
- khu vực giao = province_to_region(ParentOrder.deliveryAddressSnapshot.province).
- created_week = tuần VendorOrder.createdAt; target_week = tuần giao dự kiến: deliveredAt, nếu chưa có thì
  estimatedReadyAt, nếu chưa có thì createdAt + Product.preorderLeadDays (PREORDER) hoặc createdAt (IN_STOCK).
- order_type = ParentOrder.checkoutType (IN_STOCK / PREORDER); đơn định kỳ hiện chưa có bảng ở BE.
- hủy: VendorOrder.status = CANCELLED; cancelled_week lấy từ OrderStatusHistory (newStatus = CANCELLED).
- Nhu cầu bị chặn do hết hàng không tạo được đơn (checkout từ chối) -> cần log CheckoutQuote/CartItem
  không thành đơn nếu muốn ước lượng phần nhu cầu bị kiểm duyệt (ghi trong hạn chế).
"""
from __future__ import annotations

import pandas as pd

from .catalog import KG_PER_SALE_UNIT
from .domain import province_to_region, week_index


def _wk(s: pd.Series) -> pd.Series:
    return s.map(lambda d: week_index(d) if pd.notna(d) else pd.NA)


def orders_to_order_book(parent_orders, vendor_orders, order_items, products, product_revisions,
                         status_history=None) -> pd.DataFrame:
    po = parent_orders[["id", "checkoutType", "deliveryAddressSnapshot"]].rename(columns={"id": "parentOrderId"})
    vo = vendor_orders[["id", "parentOrderId", "vendorId", "status", "createdAt", "estimatedReadyAt", "deliveredAt"]]
    vo = vo.rename(columns={"id": "vendorOrderId"}).merge(po, on="parentOrderId")
    it = order_items[["vendorOrderId", "productId", "publishedRevisionId", "saleUnitSnapshot", "quantity"]]
    df = it.merge(vo, on="vendorOrderId")
    rev = product_revisions[["id", "categoryId"]].rename(columns={"id": "publishedRevisionId"})
    df = df.merge(rev, on="publishedRevisionId", how="left")
    df = df.merge(products[["id", "preorderLeadDays"]].rename(columns={"id": "productId"}), on="productId", how="left")
    df["kg_factor"] = df.saleUnitSnapshot.map(KG_PER_SALE_UNIT)
    df = df[df.kg_factor.notna()].copy()
    df["qty_kg"] = df.quantity.astype(float) * df.kg_factor
    df["delivery_region"] = df.deliveryAddressSnapshot.map(lambda a: province_to_region((a or {}).get("province")))
    lead = pd.to_timedelta(df.preorderLeadDays.fillna(0).astype(int), unit="D")
    planned = df.createdAt + lead.where(df.checkoutType == "PREORDER", pd.Timedelta(0))
    target = df.deliveredAt.fillna(df.estimatedReadyAt).fillna(planned)
    df["created_week"] = _wk(df.createdAt)
    df["target_week"] = _wk(target)
    df["order_type"] = df.checkoutType
    df["status"] = df.status.eq("CANCELLED").map({True: "CANCELLED", False: "ACTIVE"})
    df["cancelled_week"] = pd.NA
    if status_history is not None and len(status_history):
        c = status_history[status_history.newStatus == "CANCELLED"].groupby("vendorOrderId").createdAt.min()
        df["cancelled_week"] = _wk(df.vendorOrderId.map(c))
    out = (df.groupby(["productId", "vendorId", "categoryId", "delivery_region", "created_week", "target_week",
                       "order_type", "status", "cancelled_week"], dropna=False)
             .agg(qty_kg=("qty_kg", "sum"), n_orders=("vendorOrderId", "nunique")).reset_index())
    return out.rename(columns={"productId": "product_id", "vendorId": "vendor_id", "categoryId": "category_id"})


def revisions_to_price_history(product_revisions: pd.DataFrame) -> pd.DataFrame:
    """Lịch sử giá = các ProductRevision đã APPROVED, hiệu lực từ approvedAt (giá theo saleUnit)."""
    r = product_revisions[product_revisions.status == "APPROVED"].copy()
    r["effective_week"] = _wk(r.approvedAt)
    r["created_week"] = r.effective_week
    return r[["productId", "effective_week", "created_week", "unitPriceVnd"]].rename(
        columns={"productId": "product_id", "unitPriceVnd": "unit_price_vnd"})


def inventory_snapshot(product_inventories: pd.DataFrame, products_units: pd.DataFrame) -> pd.DataFrame:
    """Tồn kho hiện tại (kg). Cân đối dùng on_hand; reserved đã nằm trong nhu cầu cam kết (không trừ lần hai)."""
    df = product_inventories.merge(products_units, on="productId")
    f = df.saleUnit.map(KG_PER_SALE_UNIT)
    return pd.DataFrame({"product_id": df.productId, "on_hand_kg": df.onHandQuantity.astype(float) * f,
                         "reserved_kg": df.reservedQuantity.astype(float) * f}).dropna()
