"""One camera of the shop inside the site engine: its own tracker (ByteTrack), zones (per counter), floor calibration,
and what it hands to the shop-wide person list (fusion.py). The person model itself is shared by all cameras and
runs in the site engine's workers (site.py), which call process() with each analysed picture.

Camera roles: overhead (above a counter: what happened), face (facing customers: who), wide (corners / middle of the
shop: where people go). The role sets the default analysis rate and how a person's floor point is taken.
"""
from __future__ import annotations

import logging
import threading
import time
from collections import deque

import cv2
import numpy as np
import yaml

from . import draw as D
from . import zones as Z
from .fusion import Floor, Fusion
from .roles import RoleJudge

log = logging.getLogger("camera")
DEFAULT_FPS = {"overhead": 8.0, "face": 4.0, "wide": 3.0}


def make_tracker(tracker_yaml):
    from ultralytics.trackers.byte_tracker import BYTETracker
    from ultralytics.utils import IterableSimpleNamespace
    with open(tracker_yaml, encoding="utf-8") as f:
        return BYTETracker(IterableSimpleNamespace(**yaml.safe_load(f)))


class Track:
    __slots__ = ("tid", "box", "kps", "kconf", "first", "last", "hits", "gid", "face_t", "feat_t", "nobody", "counter", "zone")

    def __init__(self, tid, now):
        self.tid, self.first, self.last, self.hits, self.gid = tid, now, now, 0, None
        self.face_t = self.feat_t = 0.0
        self.nobody, self.counter, self.zone = 0, None, None
        self.box = self.kps = self.kconf = None


class CameraState:
    def __init__(self, cid, cfg, camera, tracker_yaml, rcfg, acfg):
        self.id, self.cfg, self.cam = cid, cfg, camera
        self.name = str(cfg.get("name") or cid)
        self.role = cfg.get("role") if cfg.get("role") in DEFAULT_FPS else "wide"
        self.target_fps = float(cfg.get("fps") or DEFAULT_FPS[self.role])
        self.tracker = make_tracker(tracker_yaml)
        merged, self.own_zones = Z.by_counter(cfg.get("zones"))
        anchor = "center" if self.role == "overhead" else "bottom"
        self.judge = RoleJudge(merged, rcfg.get("zone_votes", 9), rcfg.get("zone_majority", 0.6), rcfg.get("name_votes", 2), anchor)
        self.anchor = anchor
        self.floor = Floor.make(cfg.get("floor"))
        self.confirm = int(acfg.get("confirm_frames", 3))
        self.forget_s = float(acfg.get("forget_after_s", 20))
        self.face_every = float(rcfg.get("face_every_s", 1.0))
        self.feat_every = float(acfg.get("appearance_every_s", 3.0))
        self.idle_after = float(acfg.get("idle_after_s", 5))
        self.tracks: dict[int, Track] = {}
        self.lock = threading.Lock()
        # scheduling (site.py)
        self.busy, self.done_seq, self.next_due, self.last_people = False, -1, 0.0, time.time()   # starts active
        self.motion_prev, self.last_infer = None, 0.0
        # outputs
        self.view_jpg: bytes | None = None
        self.wanted = 0.0                     # last time someone looked at this camera's live view (draw only then)
        self.ai_fps, self._n, self._t = 0.0, 0, time.time()
        self.track_ms = deque(maxlen=200)
        self.idle = False
        self._rr = 0

    # ------------------------------------------------------------------ one analysed picture
    def process(self, result, frame, now, fusion: Fusion, flock, faces=None, appearance=None):
        h, w = frame.shape[:2]
        rows = self.tracker.update(result.boxes.cpu().numpy(), frame)        # also with no people: lost tracks age
        kxy = result.keypoints.xy.cpu().numpy() if result.keypoints is not None and len(result.boxes) else None
        kcf = result.keypoints.conf.cpu().numpy() if kxy is not None and result.keypoints.conf is not None else None
        seen = []
        with self.lock:
            for r in rows:
                x1, y1, x2, y2, tid, idx = float(r[0]), float(r[1]), float(r[2]), float(r[3]), int(r[4]), int(r[7])
                tr = self.tracks.get(tid)
                if tr is None:
                    tr = self.tracks[tid] = Track(tid, now)
                tr.box, tr.last, tr.hits = np.array([x1, y1, x2, y2]), now, tr.hits + 1
                if kxy is not None and 0 <= idx < len(kxy):
                    tr.kps, tr.kconf = kxy[idx], kcf[idx] if kcf is not None else np.ones(17)
                st = self.judge.update(tid, tr.box, w, h)
                ax, ay = self.judge.anchor_point(tr.box, w, h)
                tr.counter = next((c for c, zs in self.own_zones.items() if Z.zone_at(zs, ax, ay, ("staff", "customer", "tray_area", "billing", "case"))), None)
                tr.zone = Z.zone_at(self.judge.zones, ax, ay, ("staff", "customer"))
                if tr.hits < self.confirm:
                    continue
                floor = self.floor.to_floor(ax, ay) if self.floor else None
                if appearance is not None and now - tr.feat_t >= self.feat_every:      # in the background (AppearanceQueue)
                    c = _crop(frame, tr.box)
                    if c is not None and appearance.submit((self.id, tid), c.copy()):
                        tr.feat_t = now
                with flock:
                    gp = fusion.update(self.id, tid, now, floor, None, st.zone_role)
                tr.gid = gp.gid
                seen.append(tr)
            for tid in [k for k, t in self.tracks.items() if now - t.last > self.forget_s]:
                self.tracks.pop(tid)
                self.judge.forget(tid)
                with flock:
                    fusion.lost(self.id, tid)
        if len(rows) or seen:                     # anyone tracked (confirmed or not) keeps the camera active
            self.last_people = now
        self._face_step(frame, seen, now, fusion, flock, faces)
        self._n += 1
        if now - self._t >= 2:
            self.ai_fps, self._n, self._t = self._n / (now - self._t), 0, now

    def _face_step(self, frame, seen, now, fusion, flock, faces):
        if faces is None or faces.db.empty or not seen:
            return
        with flock:
            want = [t for t in seen if fusion.people.get(t.gid) and fusion.people[t.gid].face_id is None
                    and t.nobody < 12 and now - t.face_t >= self.face_every]
        if not want:
            return
        t = want[self._rr % len(want)]
        self._rr += 1
        x1, y1, x2, y2 = [int(v) for v in t.box]
        hh = y2 - y1
        crop = frame[max(0, y1 - hh // 10):max(1, y1 + int(hh * 0.6)), max(0, x1):max(x1 + 1, x2)].copy()
        if faces.submit((self.id, t.tid), crop):
            t.face_t = now

    def face_result(self, tid, res, fusion, flock):
        with self.lock:
            t = self.tracks.get(tid)
            if t is None:
                return
            if not res.get("staff_id"):
                t.nobody += 1
                return
            st = self.judge.st.get(tid)
            if st is not None:
                st.face_hits[res["staff_id"]] += 1
                if st.face_hits[res["staff_id"]] >= self.judge.name_votes and t.gid is not None:
                    with flock:
                        fusion.face(t.gid, res["staff_id"], res.get("name"))

    # ------------------------------------------------------------------ motion (cameras with nobody in view)
    def quiet(self, frame, now, pixel=25, frac=0.003):
        """True when nobody was in view for idle_after s and the picture has not changed: the model can be skipped."""
        small = cv2.GaussianBlur(cv2.cvtColor(cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY), (5, 5), 0)
        moved = self.motion_prev is None or float((cv2.absdiff(small, self.motion_prev) > pixel).mean()) >= frac
        self.motion_prev = small
        self.idle = now - self.last_people > self.idle_after
        return self.idle and not moved

    # ------------------------------------------------------------------ outputs
    def people(self, fusion, flock, w, h):
        now, out = time.time(), []
        with self.lock, flock:
            for t in self.tracks.values():
                if t.hits < self.confirm or now - t.last > 2.0 or t.gid is None:
                    continue
                gp = fusion.people.get(t.gid)
                x1, y1, x2, y2 = [float(v) for v in t.box]
                out.append({"track": t.tid, "gid": t.gid, "role": gp.role if gp else "customer", "reason": gp.reason if gp else "default",
                            "name": gp.face_name if gp else None, "counter": t.counter, "zone": t.zone,
                            "box": [round(x1 / w, 4), round(y1 / h, 4), round(x2 / w, 4), round(y2 / h, 4)],
                            "seconds": round(now - t.first, 1)})
        return out

    def render(self, frame, fusion, flock, counter_names, pieces=(), hands=(), trays=None):
        img = frame.copy()
        D.zones(img, self.own_zones, counter_names)
        now = time.time()
        with self.lock, flock:
            for t in self.tracks.values():
                if t.hits < self.confirm or now - t.last > 1.0 or t.gid is None:
                    continue
                gp = fusion.people.get(t.gid)
                role = gp.role if gp else "customer"
                text = f"G{t.gid} {'STAFF' if role == 'staff' else 'CUSTOMER'}" + (f" {gp.face_name}" if gp and gp.face_name else "")
                D.person(img, t.box, role, text, t.kps, t.kconf)
        D.jewellery(img, pieces, hands)
        for i, line in enumerate(trays or []):
            D.label(img, line, 8, 48 + 22 * i, (120, 90, 0), (255, 255, 255))
        D.label(img, f"{self.name}  {self.ai_fps:.1f}/{self.target_fps:.0f} fps{'  idle' if self.idle else ''}", 8, 24, (40, 40, 40), (255, 255, 255))
        self.view_jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 75])[1].tobytes()

    def raw_jpg(self):
        """The plain picture (zone drawing), encoded only when asked for."""
        f = self.cam.frame
        return None if f is None else cv2.imencode(".jpg", self.cam.fit(f), [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes()


def _crop(frame, box, pad=0.05):
    x1, y1, x2, y2 = [int(v) for v in box]
    h, w = frame.shape[:2]
    px, py = int((x2 - x1) * pad), int((y2 - y1) * pad)
    c = frame[max(0, y1 - py):min(h, y2 + py), max(0, x1 - px):min(w, x2 + px)]
    return c if c.size else None

