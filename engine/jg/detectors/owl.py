"""OWLv2 (Google, Apache-2.0) with fixed words, OpenVINO on the processor. Slow (seconds) but it finds the single rings
of a full tray, which the fast zero-shot models do not. Used to count a still tray, never on live video."""
from __future__ import annotations

import json
import time

import cv2
import numpy as np

from .base import KINDS, Detector, Found


class OwlDetector(Detector):
    def __init__(self, path, conf, cpu_threads):
        import torch  # noqa: F401  (brings the Visual C++ runtime files openvino needs)
        import openvino as ov
        c = json.loads((path / "classes.json").read_text())
        self.kinds = [KINDS.get(k, k) for k in c["classes"]]
        self.size, self.conf, self.name = int(c["size"]), conf, path.name
        self.mean, self.std = np.array(c["mean"], np.float32), np.array(c["std"], np.float32)
        self.model = ov.Core().compile_model(str(path / "model.xml"), "CPU", {"INFERENCE_NUM_THREADS": cpu_threads, "ENABLE_CPU_PINNING": False})

    def detect(self, img):
        t = time.perf_counter()
        h, w = img.shape[:2]
        k = self.size / max(h, w)
        s = cv2.cvtColor(cv2.resize(img, (max(1, round(w * k)), max(1, round(h * k))), interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC), cv2.COLOR_BGR2RGB)
        sq = np.full((self.size, self.size, 3), 127.5, np.float32)
        sq[:s.shape[0], :s.shape[1]] = s
        out = self.model([((sq / 255 - self.mean) / self.std).transpose(2, 0, 1)[None]])
        scores, b = out[0][0], out[1][0] * max(h, w)                # boxes: fractions of the padded square
        c, conf = scores.argmax(1), scores.max(1)
        keep = conf >= self.conf
        c, conf, b = c[keep], conf[keep], b[keep]
        xy = np.stack([b[:, 0] - b[:, 2] / 2, b[:, 1] - b[:, 3] / 2, b[:, 0] + b[:, 2] / 2, b[:, 1] + b[:, 3] / 2], 1) if len(b) else np.zeros((0, 4))
        is_tray = np.array([self.kinds[i] == "tray" for i in c], bool)
        res = []
        for group in (is_tray, ~is_tray):                            # a ring in a tray must not be merged with the tray
            i = np.where(group)[0]
            i = i[np.array(cv2.dnn.NMSBoxes([[*map(float, (p[0], p[1], p[2] - p[0], p[3] - p[1]))] for p in xy[i]], conf[i].astype(float).tolist(),
                                            self.conf, 0.45), int).flatten()] if len(i) else i
            res += [Found(self.kinds[c[j]], float(conf[j]), tuple(float(v) for v in xy[j])) for j in i]
        self._took((time.perf_counter() - t) * 1000)
        return res


def count_pieces(found, shape, max_share=0.12):
    """Pieces of one tray picture: no trays, no boxes over a large part of the picture (a whole row or tray called
    'necklace'), and no box that merely wraps several smaller ones."""
    h, w = shape[:2]
    ps = [f for f in found if f.kind != "tray" and (f.box[2] - f.box[0]) * (f.box[3] - f.box[1]) <= max_share * w * h]
    def holds(a, b):
        cx, cy = (b.box[0] + b.box[2]) / 2, (b.box[1] + b.box[3]) / 2
        return a is not b and a.box[0] < cx < a.box[2] and a.box[1] < cy < a.box[3] \
            and (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]) < 0.6 * (a.box[2] - a.box[0]) * (a.box[3] - a.box[1])
    return [p for p in ps if sum(holds(p, q) for q in ps) < 2]
