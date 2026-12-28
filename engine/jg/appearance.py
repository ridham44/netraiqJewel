"""Appearance of a person (to recognise the same person in another camera), adapted from NetraIQ WorkPass
desktop/engine/reid.py (features + similarity only):
  * body embedding   OpenCV Zoo person ReID (YouTu, Apache-2.0): clothes, body shape, carried items
  * clothing colour  HSV colour histograms of the upper and lower body
similarity = 0.7 * body cosine + 0.3 * colour overlap (0..1). Not used for anything kept: features live only in
memory while the person is in the shop (no customer appearance database).
"""
from __future__ import annotations

import threading
from pathlib import Path

import cv2
import numpy as np

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


class Appearance:
    def __init__(self, model_path: Path):
        self.net = cv2.dnn.readNet(str(model_path))
        self.lock = threading.Lock()

    def features(self, img):
        """BGR person crop -> {"body", "col"}, or None when the crop is too small to say much."""
        if img is None or img.shape[0] < 60 or img.shape[1] < 25:
            return None
        x = cv2.resize(img, (128, 256))[:, :, ::-1].astype(np.float32) / 255
        x = (x - MEAN) / STD
        with self.lock:
            self.net.setInput(x.transpose(2, 0, 1)[None].astype(np.float32))
            b = self.net.forward().ravel().astype(np.float32)
        b /= np.linalg.norm(b) + 1e-9
        h, w = img.shape[:2]
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        cols = []
        for y0, y1 in ((0.15, 0.55), (0.55, 0.95)):
            part = hsv[int(h * y0):int(h * y1), int(w * 0.15):int(w * 0.85)]
            hist = cv2.calcHist([part], [0, 1, 2], None, [12, 3, 3], [0, 180, 0, 256, 0, 256]).ravel()
            cols.append(hist / (hist.sum() + 1e-9))
        return {"body": b, "col": np.concatenate(cols).astype(np.float32)}

    @staticmethod
    def similarity(a, b):
        body = float(a["body"] @ b["body"])
        n = len(a["col"]) // 2
        col = (np.minimum(a["col"][:n], b["col"][:n]).sum() + np.minimum(a["col"][n:], b["col"][n:]).sum()) / 2
        return 0.7 * body + 0.3 * float(col)


class AppearanceQueue:
    """Appearance features in a background thread (the ReID model takes ~100 ms of processor time a person): the
    analysis never waits. callback(key, features) with key = (camera id, track id)."""

    def __init__(self, model: Appearance, callback, max_queue=16):
        import queue
        self.model, self.callback = model, callback
        self.q = queue.Queue(maxsize=max_queue)
        self.ms = 0.0
        threading.Thread(target=self._run, daemon=True, name="appearance").start()

    def submit(self, key, crop) -> bool:
        if crop is None:
            return False
        try:
            self.q.put_nowait((key, crop))
            return True
        except Exception:  # noqa: BLE001  queue full: skip, try again later
            return False

    def _run(self):
        import time
        while True:
            key, crop = self.q.get()
            t = time.perf_counter()
            try:
                f = self.model.features(crop)
                if f is not None:
                    self.callback(key, f)
            except Exception:  # noqa: BLE001
                pass
            self.ms = 0.8 * self.ms + 0.2 * (time.perf_counter() - t) * 1000
