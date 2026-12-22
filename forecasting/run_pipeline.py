"""Chạy toàn bộ pipeline dự báo nhu cầu & nguồn cung Kaggri.

    python run_pipeline.py --config configs/quick.toml
    python run_pipeline.py --config configs/full.toml
    python run_pipeline.py --config configs/quick.toml --reuse-data   # dùng lại dataset đã sinh
"""
import argparse
import json
import sys
import time

from kaggri_forecast.config import load_config
from kaggri_forecast.pipeline import run


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default="configs/quick.toml")
    ap.add_argument("--reuse-data", action="store_true")
    a = ap.parse_args()
    cfg = load_config(a.config)
    t = time.perf_counter()
    meta = run(cfg, reuse_data=a.reuse_data)
    print(json.dumps({"run_id": meta["run_id"], "output_dir": cfg["run"]["output_dir"],
                      "total_seconds": round(time.perf_counter() - t, 1)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
