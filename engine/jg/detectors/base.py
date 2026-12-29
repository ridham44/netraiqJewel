"""One interface for every jewellery detector, so a trained model replaces the zero-shot one by config only.

site.yaml:  models.pieces  = the live detector (pieces in hands / on the counter; must be fast)
            models.counter = the tray counter (still tray; may take seconds)
each: {type: yolo | owlv2, path: <in engine/models>, conf: 0.15, imgsz: 640}

  yolo    any Ultralytics detection model (OpenVINO folder or .pt). Now: YOLO-World small with the jewellery words
          built in (training/export_zeroshot.py). M5: our own trained model, same type, another path.
  owlv2   OWLv2 (Apache-2.0) with the words built in, OpenVINO
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

# what a model may call a thing -> our kinds. Anything not listed (a price tag, a hand) is passed through by name.
KINDS = {"jewelry tray": "tray", "jewellery tray": "tray", "bangle": "bracelet"}
PIECES = ("ring", "bracelet", "necklace", "earring")


@dataclass
class Found:
    kind: str            # ring | bracelet | necklace | earring | tray | ...
    conf: float
    box: tuple           # x1, y1, x2, y2 in pixels of the picture given


class Detector:
    name = "detector"
    ms = 0.0

    def detect(self, img) -> list[Found]:
        raise NotImplementedError

    def _took(self, ms):
        self.ms = ms if not self.ms else 0.8 * self.ms + 0.2 * ms


def make(spec: dict, models_dir: Path, device: str = "cpu") -> Detector:
    p = Path(models_dir) / str(spec["path"])
    if not p.exists():
        raise FileNotFoundError(f"jewellery model missing: {p} (training/export_zeroshot.py)")
    kind = spec.get("type", "yolo")
    if kind == "yolo":
        from .yolo import YoloDetector
        return YoloDetector(p, device, float(spec.get("conf", 0.15)), int(spec.get("imgsz", 640)))
    if kind == "owlv2":
        from .owl import OwlDetector
        return OwlDetector(p, float(spec.get("conf", 0.2)), int(spec.get("cpu_threads", 4)))
    raise ValueError(f"unknown detector type {kind!r}")
