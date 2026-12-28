#!/usr/bin/env python3
"""Makes a demo counter folder that plays recorded videos instead of cameras (development and tests, no camera needed).

    engine/.venv/Scripts/python engine/tools/make_demo.py [--overhead VIDEO] [--face VIDEO] [--home DIR]
    engine/.venv/Scripts/python engine/jewelguard.py --home engine/_dev_counter            (then open http://127.0.0.1:8101/video)

Default videos: the Kaggle "Shoplifting Video Dataset" (kipshidze, CC BY 4.0) in datasets/, which is a side view of a
table, not an overhead view: fine for people, tracking and zones; not for jewellery (M2 needs real overhead footage).
Zones: the table side on the right = staff side, the open floor on the left = customer side (only for the demo).
"""
import argparse
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "datasets" / "kaggle-shoplifting-kipshidze"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--overhead", default=str(DATA / "shoplifting" / "shoplifting-15.mp4"))
    ap.add_argument("--face", default="")
    ap.add_argument("--home", default=str(ROOT / "engine" / "_dev_counter"))
    ap.add_argument("--no-loop", action="store_true", help="stop the camera at the end of the video (tests)")
    a = ap.parse_args()
    home = Path(a.home)
    home.mkdir(parents=True, exist_ok=True)
    cam = lambda p: {"source": "file", "path": str(Path(p).resolve()), "loop": not a.no_loop, "width": 960, "height": 540}  # noqa: E731
    cfg = {
        "counter": {"id": "demo", "name": "Demo counter (recorded video)"},
        "cameras": {"overhead": cam(a.overhead), "face": cam(a.face) if a.face else None},
        "zones": {"overhead": {
            "staff": [[0.55, 0.35], [1.0, 0.35], [1.0, 1.0], [0.75, 1.0]],
            "customer": [[0.0, 0.35], [0.55, 0.35], [0.75, 1.0], [0.0, 1.0]],
        }, "face": {}},
    }
    (home / "counter.yaml").write_text("# Demo counter (engine/tools/make_demo.py)\n" + yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")
    print(f"demo counter written: {home / 'counter.yaml'}")


if __name__ == "__main__":
    main()
