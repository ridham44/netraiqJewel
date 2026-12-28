"""Zones drawn on a camera picture, in frame fractions (0..1), as the app's zone editor saves them.

Zone names on the overhead camera:
  staff      behind the counter: a person standing here is staff
  customer   in front of the counter: a person here is a customer (unless their face says staff)
  tray_area  the counter top where trays are put down (M2: tray counting)
  billing    the billing counter, when it is in this view (M4)
  case       the display case: a piece put back here by staff ends "cased_by_staff" (M3)
The face camera may have staff / customer zones too (optional).
"""
from __future__ import annotations

ZONE_NAMES = ("staff", "customer", "tray_area", "billing", "case")


def clean(zones: dict | None) -> dict[str, list[tuple[float, float]]]:
    """Valid polygons only (3+ points, numbers clamped to 0..1); unknown names are kept (future zones)."""
    out: dict[str, list[tuple[float, float]]] = {}
    for name, poly in (zones or {}).items():
        if not isinstance(poly, (list, tuple)) or len(poly) < 3:
            continue
        try:
            pts = [(min(1.0, max(0.0, float(p[0]))), min(1.0, max(0.0, float(p[1])))) for p in poly]
        except (TypeError, ValueError, IndexError):
            continue
        out[str(name)] = pts
    return out


def inside(poly: list[tuple[float, float]], x: float, y: float) -> bool:
    """Point in polygon (ray casting). x, y and the polygon in the same units."""
    n, hit = len(poly), False
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            hit = not hit
        j = i
    return hit


def zone_at(zones: dict[str, list[tuple[float, float]]], x: float, y: float, names=("staff", "customer")) -> str | None:
    """The first of `names` whose polygon holds the point (x, y in frame fractions), else None."""
    for n in names:
        poly = zones.get(n)
        if poly and inside(poly, x, y):
            return n
    return None
