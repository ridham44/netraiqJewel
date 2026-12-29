"""Jewellery on the overhead cameras: pieces, hands, who holds them, and the tray counts (trays.py).

Two background threads, so the person analysis never waits for them:
  live     fast detector + MediaPipe hands on the parts of the picture that matter (the tray area, each person's hands; the
           whole picture when no tray area is drawn), taken from the camera's FULL picture: a ring is a few pixels wide.
           Uses at most `share` of the time (it runs on the same graphics chip as the person model).
  counter  the slow, better detector on a still tray area
Boxes are fractions (0..1) of the picture. A piece is shown after `confirm` sightings.
"""
from __future__ import annotations

import logging
import threading
import time
from collections import Counter, deque
from pathlib import Path

import cv2
import numpy as np

from . import zones as Z
from .detectors import make
from .detectors.base import PIECES
from .hands import on_hand
from .trays import TrayWatch

log = logging.getLogger("pieces")
LWRI, RWRI = 9, 10


class PieceTrack:
    __slots__ = ("pid", "box", "kinds", "conf", "first", "last", "hits", "place", "holder", "holder_role", "places")

    def __init__(self, pid, now):
        self.pid, self.first, self.last, self.hits, self.conf = pid, now, now, 0, 0.0
        self.kinds, self.places = Counter(), deque(maxlen=5)
        self.box = self.place = self.holder = self.holder_role = None

    @property
    def kind(self):
        return self.kinds.most_common(1)[0][0]


class PieceTracker:
    """Small things seen a few times a second: matched by nearness (box overlap is useless at a ring's size)."""

    def __init__(self, confirm=3, forget_s=3.0):
        self.confirm, self.forget_s = confirm, forget_s
        self.tracks: dict[int, PieceTrack] = {}
        self.n = 0

    def update(self, dets, now):
        """dets: [(kind, conf, box, place, holder, role)]. Returns the tracks seen now."""
        def mid(b):
            return np.array([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2])
        pairs = []
        for i, d in enumerate(dets):
            size = max(d[2][2] - d[2][0], d[2][3] - d[2][1])
            for t in self.tracks.values():
                reach = max(size, t.box[2] - t.box[0], t.box[3] - t.box[1]) * 0.8 + 0.05 * min(1.0, now - t.last)
                dist = float(np.linalg.norm(mid(d[2]) - mid(t.box)))
                if dist <= reach:
                    pairs.append((dist, i, t.pid))
        used_d, used_t, seen = set(), set(), []
        for _, i, pid in sorted(pairs):
            if i not in used_d and pid not in used_t:
                used_d.add(i)
                used_t.add(pid)
                seen.append((self.tracks[pid], dets[i]))
        for i, d in enumerate(dets):
            if i not in used_d:
                self.n += 1
                self.tracks[self.n] = PieceTrack(self.n, now)
                seen.append((self.tracks[self.n], d))
        for t, (kind, conf, box, place, holder, role) in seen:
            t.box, t.conf, t.last, t.hits = box, conf, now, t.hits + 1
            t.kinds[kind] += 1
            t.places.append(place)
            t.place = Counter(t.places).most_common(1)[0][0]
            if t.place not in ("hand", "worn"):
                t.holder = t.holder_role = None
            elif holder is not None:                        # (one look without the hand keeps the last holder)
                t.holder, t.holder_role = holder, role
        for k in [k for k, t in self.tracks.items() if now - t.last > self.forget_s]:
            del self.tracks[k]
        return [t for t, _ in seen]

    def shown(self, now, fresh=1.5):
        return [t for t in list(self.tracks.values()) if t.hits >= self.confirm and now - t.last <= fresh]


class PieceView:
    """The jewellery state of one overhead camera."""

    def __init__(self, cs, a):
        self.cs, self.lock = cs, threading.Lock()
        self.tracker = PieceTracker(int(a.get("confirm", 3)), float(a.get("forget_s", 3.0)))
        self.areas = [(c, p) for c, zs in cs.own_zones.items() for p in zs.get("tray_area", [])]
        self.watch = [TrayWatch(f"{c}-{i}", float(a.get("settle_s", 1.5)), int(a.get("count_votes", 3)), int(a.get("min_tray_pieces", 2)))
                      for i, (c, _) in enumerate(self.areas)]
        self.last_n = [0] * len(self.areas)
        self.seq, self.next, self.prev, self.moving = -1, 0.0, None, 0.0
        self.hands: list = []             # [(points in fractions, person gid or None, role)]
        self.hands_t = 0.0

    def counters(self):
        return list(self.cs.own_zones) or []


def crop_px(poly_or_box, w, h, pad=0.0):
    if len(poly_or_box) == 4 and not hasattr(poly_or_box[0], "__len__"):
        x1, y1, x2, y2 = poly_or_box
    else:
        xs, ys = [p[0] for p in poly_or_box], [p[1] for p in poly_or_box]
        x1, y1, x2, y2 = min(xs), min(ys), max(xs), max(ys)
    return max(0, int((x1 - pad) * w)), max(0, int((y1 - pad) * h)), min(w, int((x2 + pad) * w) + 1), min(h, int((y2 + pad) * h) + 1)


def merge_found(items):
    """The same piece found in two overlapping crops counts once (best score wins)."""
    out = []
    for kind, conf, b in sorted(items, key=lambda x: -x[1]):
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        if not any(o[2][0] <= cx <= o[2][2] and o[2][1] <= cy <= o[2][3] for o in out):
            out.append((kind, conf, b))
    return out


class PieceEngine:
    def __init__(self, site, spec: dict, a: dict, device: str):
        self.site, self.a, self.spec = site, a, spec
        self.views = {cid: PieceView(cs, a) for cid, cs in site.cams.items() if cs.role == "overhead"}
        self.gap, self.share = 1.0 / float(a.get("fps", 3)), float(a.get("share", 0.35))
        self.live = make(spec["pieces"], site.models_dir, device)
        self.hands = self._hands()
        self.jobs: deque = deque()
        self.count_spec, self.counting = spec.get("counter"), None          # loaded when the first tray needs it
        self.count_off: str | None = None if self.count_spec else "switched off"
        self.n, self.on_tray = 0, None                                       # on_tray(counter, record, change, picture)
        self.passes = deque(maxlen=50)
        self.is_counting = False

    def _hands(self):
        p = self.site.models_dir / "hands" / "hand_landmarker.task"
        try:
            from .hands import Hands
            h = Hands(p)
            log.info("[ok]  hands: MediaPipe hand landmarks on the processor")
            return h
        except Exception as e:  # noqa: BLE001
            log.warning("[--]  hand landmarks NOT available (%s): the wrists of the person model are used", str(e).splitlines()[0][:120])
            return None

    def start(self):
        threading.Thread(target=self._loop, daemon=True, name="pieces").start()
        threading.Thread(target=self._count_loop, daemon=True, name="tray-count").start()
        log.info("[ok]  jewellery: %s on %s, %d overhead camera(s), %d tray area(s)", self.live.name, self.spec_device, len(self.views),
                 sum(len(v.areas) for v in self.views.values()))

    @property
    def spec_device(self):
        return "Intel graphics" if str(getattr(self.live, "device", "")).startswith("xpu") else "processor"

    # ------------------------------------------------------------------ live
    def _loop(self):
        while True:
            now, did = time.time(), 0.0
            for v in list(self.views.values()):
                cam = v.cs.cam
                if cam.frame is None or cam.seq == v.seq or now < v.next:
                    continue
                v.seq, v.next = cam.seq, now + self.gap
                t = time.perf_counter()
                try:
                    self.look(v, cam.frame, now)
                except Exception as e:  # noqa: BLE001
                    log.exception("%s: jewellery analysis failed: %s", v.cs.name, e)
                    time.sleep(1)
                did += time.perf_counter() - t
            time.sleep(max(0.01, did * (1 - self.share) / self.share))       # leave the rest of the time to the person model

    def _wrists(self, v, now):
        """[(x, y in fractions, gid, role, person height)] of the people now in this camera."""
        out, (w, h) = [], v.cs.cam.size
        with v.cs.lock, self.site.flock:
            for t in v.cs.tracks.values():
                if t.kps is None or now - t.last > 1.0:
                    continue
                gp = self.site.fusion.people.get(t.gid) if t.gid is not None else None
                for i in (LWRI, RWRI):
                    if t.kconf[i] >= 0.4:
                        out.append((float(t.kps[i][0]) / w, float(t.kps[i][1]) / h, t.gid, gp.role if gp else None, (t.box[2] - t.box[0]) / w))
        return out

    def _regions(self, v, wrists, w, h):
        """Parts of the picture to look at (pixels): tray areas and hands; everything when no tray area is drawn."""
        out = [crop_px(p, w, h, 0.03) for _, p in v.areas]
        if not out:
            return [(0, 0, w, h)]
        for x, y, _, _, size in wrists:
            r = max(0.09, 0.35 * size)
            if any(a <= x * w <= c and b <= y * h <= d for a, b, c, d in out):
                continue
            out.append(crop_px((x - r, y - r * w / h, x + r, y + r * w / h), w, h))
        return out[:int(self.a.get("max_regions", 4))]

    def look(self, v, frame, now):
        h, w = frame.shape[:2]
        small = cv2.GaussianBlur(cv2.cvtColor(cv2.resize(frame, (320, 180), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY), (3, 3), 0)
        if v.prev is None or float((cv2.absdiff(small, v.prev) > 18).mean()) >= 0.002:
            v.moving = now
        v.prev = small
        wrists = self._wrists(v, now)
        if wrists or now - v.moving < 5:                       # a still counter with nobody at it costs nothing
            t = time.perf_counter()
            found, hands = [], []
            for x1, y1, x2, y2 in self._regions(v, wrists, w, h):
                part = frame[y1:y2, x1:x2]
                if min(part.shape[:2]) < 24:
                    continue
                if self.hands is not None:
                    hands += [(p + (x1, y1)) for p in self.hands.detect(part)]
                for f in self.live.detect(part):
                    b = f.box
                    if f.kind in PIECES and (b[2] - b[0]) * (b[3] - b[1]) < 0.15 * w * h:
                        found.append((f.kind, f.conf, (b[0] + x1, b[1] + y1, b[2] + x1, b[3] + y1)))
            self._place(v, merge_found(found), hands, wrists, w, h, now)
            self.passes.append((time.perf_counter() - t) * 1000)
            self.n += 1
        self._trays(v, frame, small, wrists, now)

    def _place(self, v, found, hands, wrists, w, h, now):
        def person_of(x, y, reach):
            near = min(wrists, key=lambda q: np.hypot((q[0] * w - x), (q[1] * h - y)), default=None)
            return (near[2], near[3]) if near and np.hypot(near[0] * w - x, near[1] * h - y) <= max(reach, near[4] * w * 0.35) else (None, None)
        own = [(p, *person_of(p[0][0], p[0][1], float(np.linalg.norm(p[9] - p[0])) * 1.5)) for p in hands]
        with v.cs.lock:
            people = [(t.gid, [float(z) for z in t.box]) for t in v.cs.tracks.values() if now - t.last <= 1.0 and t.gid is not None]
        cw, ch = v.cs.cam.size
        dets = []
        for kind, conf, b in found:
            place, gid, role = None, None, None
            cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
            for pts, g, r in own:
                place = on_hand(kind, b, pts)
                if place:
                    gid, role = g, r
                    break
            if place is None:                                    # no hand landmarks there: close to a wrist counts as held
                g, r = person_of(cx, cy, 0)
                if g is not None:
                    place, gid, role = "hand", g, r
            if place is None and kind in ("necklace", "earring"):
                for g, (x1, y1, x2, y2) in people:
                    if x1 <= cx / w * cw <= x2 and y1 <= cy / h * ch <= y1 + 0.5 * (y2 - y1):
                        place, gid = "worn", g
                        break
            if place is None:
                place = next((z for zs in v.cs.own_zones.values() for z in [Z.zone_at(zs, cx / w, cy / h, ("tray_area", "case", "billing"))] if z), "counter")
                place = "tray" if place == "tray_area" else place
            dets.append((kind, conf, (b[0] / w, b[1] / h, b[2] / w, b[3] / h), place, gid, role))
        with v.lock:
            v.hands, v.hands_t = [(p / (w, h), g, r) for p, g, r in own], now
            v.tracker.update(dets, now)

    # ------------------------------------------------------------------ trays
    def _trays(self, v, frame, small, wrists, now):
        h, w = frame.shape[:2]
        for i, (counter, poly) in enumerate(v.areas):
            x1, y1, x2, y2 = crop_px(poly, 320, 180)
            pts = [(x, y) for x, y, *_ in wrists] + ([tuple(q) for p, _, _ in v.hands for q in p] if now - v.hands_t < 1.0 else [])
            pid = v.watch[i].look(small[y1:y2, x1:x2], any(Z.inside(poly, x, y) for x, y in pts), now)
            if pid is None:
                continue
            if self.count_off:
                v.watch[i].pending = False
                continue
            X1, Y1, X2, Y2 = crop_px(poly, w, h, 0.01)
            self.jobs.append((v, i, pid, frame[Y1:Y2, X1:X2].copy(), [((x * w - X1), (y * h - Y1)) for x, y in poly]))

    def _count_loop(self):
        from .detectors.owl import count_pieces
        while True:
            if not self.jobs:
                time.sleep(0.05)
                continue
            v, i, pid, img, poly = self.jobs.popleft()
            try:
                if self.counting is None:
                    self.counting = make(self.count_spec, self.site.models_dir)
                    log.info("[ok]  tray counter: %s on the processor", self.counting.name)
                self.is_counting = True
                found = self.counting.detect(img)
                inside = [f for f in count_pieces(found, img.shape) if Z.inside(poly, (f.box[0] + f.box[2]) / 2, (f.box[1] + f.box[3]) / 2)]
                watch, counter = v.watch[i], v.areas[i][0]
                with v.lock:
                    before = watch.record
                    change = watch.counted(pid, len(inside), any(f.kind == "tray" for f in found), time.time())
                    rec = watch.last if change == "back" else watch.record or before
                if change and self.on_tray:
                    self.on_tray(counter, rec, change, img)
            except Exception as e:  # noqa: BLE001
                v.watch[i].pending = False
                log.exception("tray count failed: %s", e)
                if self.counting is None:
                    self.count_off = str(e).splitlines()[0][:160]            # model missing: say so, do not retry for ever
                time.sleep(1)
            finally:
                self.is_counting = False

    # ------------------------------------------------------------------ outputs
    def pieces(self, cid):
        v = self.views.get(cid)
        if v is None:
            return []
        now = time.time()
        with v.lock:
            return [{"id": t.pid, "kind": t.kind, "conf": round(t.conf, 2), "box": [round(float(x), 4) for x in t.box], "place": t.place,
                     "holder": t.holder, "holder_role": t.holder_role, "seconds": round(now - t.first, 1)} for t in v.tracker.shown(now)]

    def trays(self, counter):
        out = []
        for v in self.views.values():
            with v.lock:
                out += [v.watch[i].view() for i, (c, _) in enumerate(v.areas) if c == counter]
        return out

    def hands_now(self, cid):
        v = self.views.get(cid)
        if v is None or time.time() - v.hands_t > 1.0:
            return []
        with v.lock:
            return [p for p, _, _ in v.hands]

    def perf(self):
        ms = sum(self.passes) / len(self.passes) if self.passes else 0
        n, self.n = self.n, 0
        return n, ms, self.counting.ms if self.counting else 0

    def info(self):
        return {"detector": self.live.name, "on": self.spec_device, "hands": self.hands is not None, "counter": None if self.count_off else str(self.count_spec["path"]).split("/")[-1],
                "counter_error": self.count_off}
