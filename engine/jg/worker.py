"""The analysis of one camera of a counter: people, tracks, staff / customer, live view.

M1 scope. Later milestones hook in here: hands + jewellery detection + trays (M2), custody rules (M3), concealment (M4).
"""
from __future__ import annotations

import logging
import threading
import time
from collections import deque

import cv2

from . import draw as D
from .people import Det, PeopleModel
from .roles import RoleJudge

log = logging.getLogger("worker")


class Track:
    __slots__ = ("tid", "box", "conf", "kps", "kconf", "first", "last", "hits", "face_t", "role_key")

    def __init__(self, d: Det, now):
        self.tid, self.first, self.hits, self.face_t, self.role_key = d.tid, now, 0, 0.0, None
        self.set(d, now)

    def set(self, d: Det, now):
        self.box, self.conf, self.kps, self.kconf, self.last = d.box, d.conf, d.kps, d.kconf, now
        self.hits += 1


class CamWorker(threading.Thread):
    def __init__(self, role, cam, model: PeopleModel, judge: RoleJudge, cfg: dict, faces=None):
        super().__init__(daemon=True, name=f"ai-{role}")
        self.role, self.cam, self.model, self.judge, self.faces = role, cam, model, judge, faces
        a = cfg.get("analysis", {})
        r = cfg.get("roles", {})
        self.max_fps = float(a.get("max_fps", 8))
        self.confirm = int(a.get("confirm_frames", 3))
        self.forget_s = float(a.get("forget_after_s", 20))
        self.view_every = 1.0 / max(0.5, float(a.get("view_fps", 6)))
        self.face_every = float(r.get("face_every_s", 1.0))
        self.tracks: dict[int, Track] = {}
        self.lock = threading.Lock()
        self.view_jpg: bytes | None = None
        self.raw_jpg: bytes | None = None
        self.fps = 0.0
        self.perf = {"n": 0, "busy": 0.0, "track_ms": deque(maxlen=200), "gap": 0.0, "last": None}
        self._rr = 0
        self._staff_ver = -1

    # ------------------------------------------------------------------ main loop
    def run(self):
        last_seq, last_view, n, t_fps = -1, 0.0, 0, time.time()
        while True:
            if self.cam.frame is None or self.cam.seq == last_seq:
                time.sleep(0.005)
                continue
            last_seq, frame = self.cam.seq, self.cam.frame
            t0 = time.time()
            try:
                self.step(frame, t0)
            except Exception as e:  # noqa: BLE001
                log.exception("%s camera analysis failed: %s", self.role, e)
            if t0 - last_view >= self.view_every:
                self.render(frame)
                last_view = t0
            busy = time.time() - t0
            p = self.perf
            p["n"] += 1
            p["busy"] += busy
            if p["last"] is not None:
                p["gap"] = max(p["gap"], t0 - p["last"])
            p["last"] = t0
            n += 1
            if t0 - t_fps >= 2:
                self.fps, n, t_fps = n / (t0 - t_fps), 0, t0
            time.sleep(max(0.0, 1.0 / self.max_fps - busy))

    def step(self, frame, now):
        h, w = frame.shape[:2]
        t = time.perf_counter()
        dets = self.model.track(frame)
        self.perf["track_ms"].append((time.perf_counter() - t) * 1000)
        if not self.perf.get("first"):
            self.perf["first"] = True
            log.info("STARTUP %s camera: first picture analysed (%.1fs; %d people)", self.role, time.perf_counter() - t, len(dets))
        if self.faces is not None and self.faces.db.version != self._staff_ver:
            self._staff_ver = self.faces.db.version
            self.judge.staff_changed()
        with self.lock:
            for d in dets:
                tr = self.tracks.get(d.tid)
                if tr is None:
                    tr = self.tracks[d.tid] = Track(d, now)
                else:
                    tr.set(d, now)
                st = self.judge.update(d.tid, d.box, w, h)
                if tr.hits >= self.confirm:
                    key = (st.role, st.reason, st.face_name)
                    if key != tr.role_key:
                        if tr.role_key is not None or st.role == "staff":
                            log.info("ROLE  %s #%d -> %s (%s%s)", self.role, d.tid, st.role, st.reason,
                                     f": {st.face_name}" if st.face_name else "")
                        tr.role_key = key
            for tid in [k for k, tr in self.tracks.items() if now - tr.last > self.forget_s]:
                self.tracks.pop(tid)
                self.judge.forget(tid)
            ready = [tr for tr in self.tracks.values() if tr.last == now and tr.hits >= self.confirm]
        self._face_step(frame, ready, now)

    def _face_step(self, frame, ready, now):
        """One face check per picture (round robin) for people who still need one."""
        if self.faces is None or self.faces.db.empty or not ready:
            return
        want = [tr for tr in ready if self.judge.wants_face(tr.tid) and now - tr.face_t >= self.face_every]
        if not want:
            return
        tr = want[self._rr % len(want)]
        self._rr += 1
        x1, y1, x2, y2 = [int(v) for v in tr.box]
        hh = y2 - y1
        crop = frame[max(0, y1 - hh // 10):max(1, y1 + int(hh * 0.6)), max(0, x1):max(x1 + 1, x2)].copy()
        if self.faces.submit((self.role, tr.tid), crop):
            tr.face_t = now

    def face_result(self, tid, res):
        with self.lock:
            self.judge.face_result(tid, res)

    # ------------------------------------------------------------------ outputs
    def people(self):
        """Confirmed people now in view, for /api/state (boxes in frame fractions)."""
        f = self.cam.frame
        if f is None:
            return []
        h, w = f.shape[:2]
        now = time.time()
        out = []
        with self.lock:
            for tr in self.tracks.values():
                if tr.hits < self.confirm or now - tr.last > 2.0:
                    continue
                st = self.judge.st.get(tr.tid)
                x1, y1, x2, y2 = [float(v) for v in tr.box]
                out.append({"track": tr.tid, "role": st.role if st else "customer", "reason": st.reason if st else "default",
                            "name": st.face_name if st else None, "box": [round(x1 / w, 4), round(y1 / h, 4), round(x2 / w, 4), round(y2 / h, 4)],
                            "seconds": round(now - tr.first, 1)})
        return out

    def render(self, frame):
        img = frame.copy()
        D.zones(img, self.judge.zones)
        now = time.time()
        with self.lock:
            for tr in self.tracks.values():
                if tr.hits < self.confirm or now - tr.last > 1.0:
                    continue
                st = self.judge.st.get(tr.tid)
                role = st.role if st else "customer"
                text = f"#{tr.tid} {'STAFF' if role == 'staff' else 'CUSTOMER'}"
                if st and st.face_name:
                    text += f" {st.face_name}"
                D.person(img, tr.box, role, text, tr.kps, tr.kconf)
        D.label(img, f"{self.role.upper()}  {self.fps:.1f} fps", 8, 24, (40, 40, 40), (255, 255, 255))
        self.view_jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 75])[1].tobytes()
        self.raw_jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes()
