"""Zones drawn on a camera picture, in frame fractions (0..1), as the app's zone editor saves them.

Zone names:
  staff      behind a counter: a person standing here is staff
  customer   in front of a counter: a person here is a customer (unless their face says staff)
  tray_area  the counter top where trays are put down (tray counting)
  billing    the billing counter, when it is in this view
  case       the display case: a piece put back here by staff ends "cased_by_staff"
One camera can see several counters (a corner camera), so each name holds a list of polygons, and a camera's zones
come per counter: {counter_id: {name: polygon}} (see by_counter()).
"""
from __future__ import annotations

ZONE_NAMES = ("staff", "customer", "tray_area", "billing", "case")
Poly = list[tuple[float, float]]


def _poly(p) -> Poly | None:
    if not isinstance(p, (list, tuple)) or len(p) < 3:
        return None
    try:
        return [(min(1.0, max(0.0, float(q[0]))), min(1.0, max(0.0, float(q[1])))) for q in p]
    except (TypeError, ValueError, IndexError):
        return None


def clean(zones: dict | None) -> dict[str, list[Poly]]:
    """{name: polygon or [polygons]} -> {name: [valid polygons]} (3+ points, numbers clamped to 0..1)."""
    out: dict[str, list[Poly]] = {}
    for name, v in (zones or {}).items():
        polys = [v] if _poly(v) is not None else (list(v) if isinstance(v, (list, tuple)) else [])
        good = [q for q in (_poly(p) for p in polys) if q is not None]
        if good:
            out[str(name)] = good
    return out


def by_counter(per_counter: dict | None) -> tuple[dict[str, list[Poly]], dict[str, dict[str, list[Poly]]]]:
    """{counter: {name: polygon}} -> (all counters' zones merged by name, each counter's own zones)."""
    merged: dict[str, list[Poly]] = {}
    own: dict[str, dict[str, list[Poly]]] = {}
    for counter, zs in (per_counter or {}).items():
        c = clean(zs)
        if c:
            own[str(counter)] = c
            for name, polys in c.items():
                merged.setdefault(name, []).extend(polys)
    return merged, own


def inside(poly: Poly, x: float, y: float) -> bool:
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


def zone_at(zones: dict[str, list[Poly]], x: float, y: float, names=("staff", "customer")) -> str | None:
    """The first of `names` with a polygon holding the point (x, y in frame fractions), else None."""
    for n in names:
        if any(inside(p, x, y) for p in zones.get(n) or ()):
            return n
    return None
