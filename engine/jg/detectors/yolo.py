"""Ultralytics detection model (YOLO-World with fixed words now, our trained model later). AGPL-3.0: LICENSES-MODELS.md."""
from __future__ import annotations

import time

from .base import KINDS, Detector, Found


class YoloDetector(Detector):
    def __init__(self, path, device, conf, imgsz):
        from ultralytics import YOLO
        self.model, self.device, self.conf, self.imgsz = YOLO(str(path), task="detect"), device, conf, imgsz
        self.name = path.name.replace("_openvino_model", "")

    def detect(self, img):
        t = time.perf_counter()
        r = self.model.predict(img, imgsz=self.imgsz, conf=self.conf, iou=0.5, agnostic_nms=True, max_det=100, verbose=False, device=self.device)[0]
        self._took((time.perf_counter() - t) * 1000)
        return [Found(KINDS.get(r.names[int(c)], r.names[int(c)]), float(s), tuple(float(v) for v in b))
                for c, s, b in zip(r.boxes.cls.tolist(), r.boxes.conf.tolist(), r.boxes.xyxy.tolist())]
