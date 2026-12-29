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


def zones(img, per_counter: dict, counter_names: dict | None = None):
    """per_counter: {counter: {name: [polygons]}}; labels say the zone and, with several counters, which counter."""
    h, w = img.shape[:2]
    over = img.copy()
    items = [(c, n, p) for c, zs in per_counter.items() for n, polys in zs.items() for p in polys]
    for _, name, poly in items:
        pts = np.array([[int(x * w), int(y * h)] for x, y in poly], np.int32)
        col = ZONE_COLOR.get(name, (200, 200, 200))
        cv2.fillPoly(over, [pts], col)
        cv2.polylines(img, [pts], True, col, 2, cv2.LINE_AA)
    cv2.addWeighted(over, 0.15, img, 0.85, 0, img)
    many = len(per_counter) > 1
    for c, name, poly in items:
        x, y = min(p[0] for p in poly) * w, min(p[1] for p in poly) * h
        text = ZONE_LABEL.get(name, name.upper()) + (f" ({(counter_names or {}).get(c, c)})" if many else "")
        label(img, text, x + 4, y + 20, ZONE_COLOR.get(name, (200, 200, 200)), scale=0.45)


def person(img, box, role, text, kps=None, kconf=None):
    c = ROLE_COLOR.get(role, (200, 200, 200))
    x1, y1, x2, y2 = [int(v) for v in box]
    cv2.rectangle(img, (x1, y1), (x2, y2), c, 2)
    if kps is not None and kconf is not None:
        for a, b in SKELETON:
            if kconf[a] > 0.4 and kconf[b] > 0.4:
                cv2.line(img, tuple(int(v) for v in kps[a]), tuple(int(v) for v in kps[b]), c, 1, cv2.LINE_AA)
    label(img, text, x1, y1, c)


PIECE = (200, 200, 0)          # BGR: teal for jewellery (red is only for evidence marks)


def jewellery(img, pieces, hands=()):
    """pieces: dicts with box (fractions), kind, place; hands: 21 points each (fractions)."""
    h, w = img.shape[:2]
    for p in hands:
        for x, y in p:
            cv2.circle(img, (int(x * w), int(y * h)), 2, (255, 255, 255), -1, cv2.LINE_AA)
    for p in pieces:
        x1, y1, x2, y2 = p["box"]
        cv2.rectangle(img, (int(x1 * w), int(y1 * h)), (int(x2 * w), int(y2 * h)), PIECE, 2)
        who = f" G{p['holder']}" if p.get("holder") else ""
        label(img, f"{p['kind']} {p['place']}{who}", x1 * w, y1 * h, PIECE, scale=0.42)
