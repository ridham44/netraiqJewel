"""Evidence marks: where to look in "the moment" photo of an alarm / warning.

The saved photo stays as the camera took it (evidence must not be altered); the marks are stored next to it in the
event file (`marks`) and drawn in red by the app, which can switch them off. A marked copy can be made for printing
with draw_marks().

  hands   an ellipse around the suspect's hands (pose wrists, with room for the piece they hold)
  person  a thin box around the suspect
  piece   a box around a jewellery piece (from the jewellery detector, M2)
Boxes are fractions (0..1) of the photo: [x1, y1, x2, y2].
"""
from __future__ import annotations

import cv2
import numpy as np

LWRI, RWRI, LELB, RELB = 9, 10, 7, 8
RED = (40, 40, 230)          # BGR


def _norm(box, w, h):
    x1, y1, x2, y2 = box
    c = lambda v, m: round(float(min(1.0, max(0.0, v / m))), 4)  # noqa: E731
    return [c(x1, w), c(y1, h), c(x2, w), c(y2, h)]


def marks_for(person_box, kps=None, kconf=None, size=(1, 1), pieces=(), min_conf=0.35) -> list[dict]:
    """Marks for one suspect: their hands (when the wrists are seen), their box, and any piece boxes (pixels in)."""
    w, h = size
    x1, y1, x2, y2 = [float(v) for v in person_box]
    out = []
    if kps is not None and kconf is not None:
        pts = [kps[i] for i in (LWRI, RWRI) if kconf[i] >= min_conf]
        if pts:
            p = np.array(pts, np.float32)
            r = max(0.12 * (x2 - x1), 0.06 * (y2 - y1), 18.0)         # a hand + a held piece around each wrist
            hx1, hy1 = p[:, 0].min() - r, p[:, 1].min() - r
            hx2, hy2 = p[:, 0].max() + r, p[:, 1].max() + r
            out.append({"kind": "hands", "box": _norm((hx1, hy1, hx2, hy2), w, h)})
    out.append({"kind": "person", "box": _norm((x1, y1, x2, y2), w, h)})
    for b in pieces:
        out.append({"kind": "piece", "box": _norm(b, w, h)})
    return out


def draw_marks(img, marks):
    """A copy of the photo with the marks drawn in red (for printing / sharing a single picture)."""
    out = img.copy()
    h, w = out.shape[:2]
    t = max(2, round(w / 300))
    for m in marks:
        x1, y1, x2, y2 = m["box"][0] * w, m["box"][1] * h, m["box"][2] * w, m["box"][3] * h
        if m["kind"] == "hands":
            cv2.ellipse(out, (int((x1 + x2) / 2), int((y1 + y2) / 2)), (int((x2 - x1) / 2), int((y2 - y1) / 2)), 0, 0, 360, RED, t + 1, cv2.LINE_AA)
        else:
            cv2.rectangle(out, (int(x1), int(y1)), (int(x2), int(y2)), RED, t if m["kind"] == "piece" else max(1, t - 1), cv2.LINE_AA)
    return out
