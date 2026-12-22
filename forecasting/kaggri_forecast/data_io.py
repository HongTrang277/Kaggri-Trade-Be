"""Lưu/đọc bảng dữ liệu thực nghiệm (dim_* dạng CSV, fact_* dạng Parquet)."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pandas as pd


def save_tables(tables: dict[str, pd.DataFrame], out_dir: str | Path) -> dict:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    manifest = {}
    for name, df in tables.items():
        if name.startswith("fact_"):
            path = out / f"{name}.parquet"
            df.to_parquet(path, index=False)
        else:
            path = out / f"{name}.csv"
            df.to_csv(path, index=False, encoding="utf-8")
        manifest[name] = dict(file=path.name, rows=int(len(df)), columns=list(map(str, df.columns)),
                              sha256=hashlib.sha256(path.read_bytes()).hexdigest()[:16])
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest


def load_tables(in_dir: str | Path) -> dict[str, pd.DataFrame]:
    d = Path(in_dir)
    manifest = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
    out = {}
    for name, meta in manifest.items():
        p = d / meta["file"]
        out[name] = pd.read_parquet(p) if p.suffix == ".parquet" else pd.read_csv(p, encoding="utf-8")
    return out
