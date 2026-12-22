"""Đọc cấu hình TOML và chuẩn hóa đường dẫn."""
from __future__ import annotations

import tomllib
from pathlib import Path

FORECAST_ROOT = Path(__file__).resolve().parents[1]


def load_config(path: str | Path) -> dict:
    path = Path(path)
    if not path.is_absolute():
        path = (Path.cwd() / path) if (Path.cwd() / path).exists() else FORECAST_ROOT / path
    with open(path, "rb") as fh:
        cfg = tomllib.load(fh)
    cfg["_config_path"] = str(path)
    run = cfg["run"]
    for key in ("data_dir", "output_dir", "seed_data_dir"):
        run[key] = str((FORECAST_ROOT / run[key]).resolve())
    lo, hi = cfg["split"]["val_origins"]
    cfg["split"]["val_origin_list"] = list(range(lo, hi + 1))
    lo, hi = cfg["split"]["plot_origins"]
    cfg["split"]["plot_origin_list"] = list(range(lo, hi + 1))
    return cfg
