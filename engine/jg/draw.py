"""Live-view drawings: zones, people (green = staff, orange = customer) with their label, skeleton."""
from __future__ import annotations

import cv2
import numpy as np

from .people import SKELETON

ROLE_COLOR = {"staff": (90, 200, 60), "customer": (0, 150, 255)}          # BGR
ZONE_COLOR = {"staff": (90, 200, 60), "customer": (0, 150, 255), "tray_area": (230, 200, 40),
              "billing": (200, 90, 220), "case": (180, 180, 180)}
ZONE_LABEL = {"staff": "STAFF SIDE", "customer": "CUSTOMER SIDE", "tray_area": "TRAY AREA", "billing": "BILLING", "case": "CASE"}


def label(img, text, x, y, bg, fg=(0, 0, 0), scale=0.5):
    (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, scale, 1)
    x, y = int(max(0, x)), int(max(th + 6, y))
    cv2.rectangle(img, (x, y - th - 6), (x + tw + 6, y), bg, -1)
    cv2.putText(img, text, (x + 3, y - 4), cv2.FONT_HERSHEY_SIMPLEX, scale, fg, 1, cv2.LINE_AA)


def zones(img, zs: dict):
    h, w = img.shape[:2]
    over = img.copy()
    for name, poly in zs.items():
        pts = np.array([[int(x * w), int(y * h)] for x, y in poly], np.int32)
        c = ZONE_COLOR.get(name, (200, 200, 200))
        cv2.fillPoly(over, [pts], c)
        cv2.polylines(img, [pts], True, c, 2, cv2.LINE_AA)
    cv2.addWeighted(over, 0.15, img, 0.85, 0, img)
    for name, poly in zs.items():
        x = min(p[0] for p in poly) * w
        y = min(p[1] for p in poly) * h
        label(img, ZONE_LABEL.get(name, name.upper()), x + 4, y + 20, ZONE_COLOR.get(name, (200, 200, 200)), scale=0.45)


def person(img, box, role, text, kps=None, kconf=None):
    c = ROLE_COLOR.get(role, (200, 200, 200))
    x1, y1, x2, y2 = [int(v) for v in box]
    cv2.rectangle(img, (x1, y1), (x2, y2), c, 2)
    if kps is not None and kconf is not None:
        for a, b in SKELETON:
            if kconf[a] > 0.4 and kconf[b] > 0.4:
                cv2.line(img, tuple(int(v) for v in kps[a]), tuple(int(v) for v in kps[b]), c, 1, cv2.LINE_AA)
    label(img, text, x1, y1, c)
