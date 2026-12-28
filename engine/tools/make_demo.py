#!/usr/bin/env python3
"""Makes a demo site folder that plays recorded videos instead of cameras (development, load tests; no camera needed).

    engine/.venv/Scripts/python engine/tools/make_demo.py [--cameras 6] [--home DIR]
    engine/.venv/Scripts/python engine/jewelguard.py --home engine/_dev_site        (live view: /video?cam=<id>)

Videos: the Kaggle "Shoplifting Video Dataset" (kipshidze, CC BY 4.0) in datasets/: side views of a table, NOT
overhead counter footage, and each camera plays a different scene (so cross-camera matching has nothing to join).
Good for: load (how many cameras this PC can analyse at once), tracking, zones, roles. The demo shop: counters 1 and 2,
each with an overhead and a face camera, plus corner / middle (wide) cameras.
"""
import argparse
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "datasets" / "kaggle-shoplifting-kipshidze"
PLAN = [  # id, name, role, video, counter whose zones it carries
    ("cam-c1-over", "Counter 1 overhead", "overhead", "shoplifting/shoplifting-15.mp4", "ctr-1"),
    ("cam-c1-face", "Counter 1 face", "face", "normal/normal-20.mp4", "ctr-1"),
    ("cam-c2-over", "Counter 2 overhead", "overhead", "shoplifting/shoplifting-26.mp4", "ctr-2"),
    ("cam-c2-face", "Counter 2 face", "face", "normal/normal-31.mp4", "ctr-2"),
    ("cam-corner-1", "Corner 1", "wide", "shoplifting/shoplifting-37.mp4", None),
    ("cam-middle", "Middle", "wide", "normal/normal-42.mp4", None),
    ("cam-corner-2", "Corner 2", "wide", "shoplifting/shoplifting-48.mp4", None),
    ("cam-door", "Door", "wide", "normal/normal-53.mp4", None),
]
ZONES = {"staff": [[0.55, 0.35], [1.0, 0.35], [1.0, 1.0], [0.75, 1.0]],
         "customer": [[0.0, 0.35], [0.55, 0.35], [0.75, 1.0], [0.0, 1.0]]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cameras", type=int, default=6, help=f"how many cameras (1-{len(PLAN)})")
    ap.add_argument("--home", default=str(ROOT / "engine" / "_dev_site"))
    a = ap.parse_args()
    home = Path(a.home)
    home.mkdir(parents=True, exist_ok=True)
    cams = {}
    for cid, name, role, video, counter in PLAN[:max(1, min(len(PLAN), a.cameras))]:
        cams[cid] = {"name": name, "role": role, "source": "file", "path": str((DATA / video).resolve()), "loop": True,
                     "width": 960, "height": 540, "zones": {counter: ZONES} if counter and role == "overhead" else {}}
    cfg = {"site": {"name": "Demo shop (recorded videos)"}, "cameras": cams,
           "counters": {"ctr-1": {"name": "Counter 1"}, "ctr-2": {"name": "Counter 2"}}}
    (home / "site.yaml").write_text("# Demo site (engine/tools/make_demo.py)\n" + yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")
    print(f"demo site with {len(cams)} cameras: {home / 'site.yaml'}")


if __name__ == "__main__":
    main()
