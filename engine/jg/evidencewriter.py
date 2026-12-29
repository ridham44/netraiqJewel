"""Clips and photos of a moment, for the app: 20 s before + 10 s after from the counter's overhead and face camera.

save() returns at once; a thread waits until the "after" seconds have passed, cuts the clips out of the buffers
(recorder.py) and writes <JG_HOME>/events/<id>.json LAST, with done: true. The app imports it (app/src/main/events.ts has
the file's format). Tray records go to <JG_HOME>/trays/<id>.json the same way.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import defaultdict, deque
from datetime import datetime
from pathlib import Path

import cv2

from .camera import ROT
from .recorder import FrameBuffer, PacketBuffer

log = logging.getLogger("clips")


class Evidence:
    def __init__(self, site, counters: dict, clips: dict):
        self.site, self.counters = site, counters
        self.before, self.after = float(clips.get("before_s", 20)), float(clips.get("after_s", 10))
        self.keep = self.before + self.after + 6
        self.dir, self.tray_dir = site.home / "events", site.home / "trays"
        for d in (self.dir, self.tray_dir):
            d.mkdir(parents=True, exist_ok=True)
        for f in [*self.dir.glob("*.part.mp4"), *self.dir.glob("*.h264"), *self.dir.glob("*.hevc")]:
            f.unlink(missing_ok=True)                        # half-written when the PC went off
        self.buffers: dict = {}
        self.lines: dict = defaultdict(lambda: deque(maxlen=100))       # counter -> (ts, text): what happened, for the timeline
        self.recent: dict = {}
        self.cut = threading.Lock()                          # one clip is encoded at a time
        used = {c for k in counters.values() for c in self.cams_of(k).values()}
        for cid in used:
            self._attach(cid)

    def cams_of(self, k):
        k = k or {}
        out = {r: k.get(r) for r in ("overhead", "face") if k.get(r) in self.site.cams}
        return out

    def _attach(self, cid):
        cam = self.site.cams[cid].cam
        url = ""
        if cam.cfg.get("source", "rtsp") == "rtsp":
            try:
                url = cam._url()
            except RuntimeError:
                url = ""
        if url.lower().startswith("rtsp") and self.site.cfg.get("clips", {}).get("copy_stream", True):
            self.buffers[cid] = PacketBuffer(self.site.cams[cid].name, url, self.keep, ROT.get(int(cam.cfg.get("rotate", 0) or 0)),
                                             on_fail=lambda: self._pictures(cid, "no second video connection"))
            self.buffers[cid].start()
        else:
            self._pictures(cid)

    def _pictures(self, cid, why=None):
        if cid in self.buffers and self.buffers[cid].kind == "pictures":
            return
        if why:
            log.warning("%s: %s; clips are made from the analysed pictures (8 a second)", self.site.cams[cid].name, why)
        b = FrameBuffer(self.keep)
        self.buffers[cid], self.site.cams[cid].cam.tap = b, b.add

    def note(self, counter, ts, text):
        self.lines[counter].append((ts, text))

    # ------------------------------------------------------------------ events
    def save(self, counter, level="manual", rule="manual", title="Clip saved by staff", detail=None, ts=None, **extra):
        """Returns (event id, seconds until it is ready)."""
        ts = ts or time.time()
        last = self.recent.get((counter, rule))
        if rule == "manual" and last and ts - last[1] < 5:              # pressed twice
            return last[0], self.after
        eid = f"{datetime.fromtimestamp(ts):%Y%m%d-%H%M%S}-{int(ts * 1000) % 1000:03d}-{rule}"
        self.recent[(counter, rule)] = (eid, ts)
        photos = self._photos(counter, eid)
        threading.Thread(target=self._finish, args=(counter, eid, level, rule, title, detail, ts, photos, extra), daemon=True, name="clip").start()
        return eid, self.after

    def _photos(self, counter, eid):
        """The overhead picture and the customer's face-camera picture at this very moment."""
        out, cams = {}, self.cams_of(self.counters.get(counter))
        over, face = self.site.cams.get(cams.get("overhead")), self.site.cams.get(cams.get("face"))
        if over is not None and over.cam.frame is not None:
            out["frame_photo"] = self._jpg(over.cam.frame, f"{eid}_frame.jpg")
        if face is not None and face.cam.frame is not None:
            out["face_photo"] = self._jpg(self._customer(face), f"{eid}_face.jpg")
        return out

    def _customer(self, cs):
        """The nearest customer's head and shoulders on the face camera, else its whole picture."""
        f = cs.cam.frame
        people = [p for p in cs.people(self.site.fusion, self.site.flock, *cs.cam.size) if p["role"] == "customer"]
        if not people:
            return f
        x1, y1, x2, y2 = max(people, key=lambda p: (p["box"][2] - p["box"][0]) * (p["box"][3] - p["box"][1]))["box"]
        h, w = f.shape[:2]
        px, top = 0.15 * (x2 - x1), y1 - 0.08 * (y2 - y1)
        c = f[int(max(0, top) * h):int(min(1, y1 + 0.55 * (y2 - y1)) * h), int(max(0, x1 - px) * w):int(min(1, x2 + px) * w)]
        return c if min(c.shape[:2], default=0) >= 40 else f

    def _jpg(self, img, name, folder=None):
        ok, j = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 90])
        ((folder or self.dir) / name).write_bytes(j.tobytes())
        return name

    def _finish(self, counter, eid, level, rule, title, detail, ts, photos, extra):
        time.sleep(max(0.0, ts + self.after + 0.5 - time.time()))
        clips, missing = [], []
        # every camera's moment is taken out of its buffer now; writing may have to wait for another clip
        taken = [(role, cid, self.buffers[cid].take(ts - self.before, ts + self.after)) for role, cid in self.cams_of(self.counters.get(counter)).items()]
        with self.cut:
            for role, cid, write in taken:
                name = f"{eid}_{role}.mp4"
                try:
                    t = time.time()
                    r = write(self.dir / name)
                    if r is None:
                        missing.append(self.site.cams[cid].name)
                        continue
                    clips.append({"role": role, "file": name, "start_ts": r[0], "seconds": r[1]})
                    log.info("clip %s: %.1f s from the %s, written in %.1f s", name, r[1], self.buffers[cid].kind, time.time() - t)
                except Exception as e:  # noqa: BLE001
                    missing.append(self.site.cams[cid].name)
                    log.exception("clip %s failed: %s", name, e)
        if missing:
            detail = ((detail or "") + f" No video could be saved from: {', '.join(missing)}.").strip()
        lines = [{"ts": t, "text": x} for t, x in list(self.lines[counter]) if ts - max(self.before, 120) <= t <= ts + self.after]
        self._json(self.dir / f"{eid}.json", {"id": eid, "counter": counter, "level": level, "rule": rule, "ts": ts,
                   "at": f"{datetime.fromtimestamp(ts):%Y-%m-%d %H:%M:%S}", "title": title, "detail": detail, "timeline": lines[-40:],
                   "marks": [], **photos, **extra, "clips": clips, "done": True})

    def _json(self, path: Path, d):
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(d), encoding="utf-8")
        os.replace(tmp, path)

    # ------------------------------------------------------------------ trays
    def tray(self, counter, r, change, img):
        if change == "out":
            self.note(counter, r.out_at, f"Tray on the counter: about {r.count_out} pieces")
        elif change == "now":
            self.note(counter, time.time(), f"Tray counted again: about {r.count_now} pieces")
        else:
            self.note(counter, r.back_at, f"Tray gone from the counter: went out with about {r.count_out}, last seen with about {r.count_back} ({r.status})")
        photo = {}
        if change != "back":
            photo["out_photo" if r.count_now == r.count_out and change == "out" else "back_photo"] = self._jpg(img, f"{r.id}_{change}.jpg", self.tray_dir)
        self._json(self.tray_dir / f"{r.id}-{time.time_ns()}.json", {"id": r.id, "counter": counter, "out_at": r.out_at, "back_at": r.back_at,
                   "count_out": r.count_out, "count_now": r.count_now, "count_back": r.count_back, "status": r.status, **photo})
        log.info("%s: tray %s: out %s now %s back %s (%s)", counter, change, r.count_out, r.count_now, r.count_back, r.status)

    def info(self):
        return {self.site.cams[c].name: {"from": b.kind, "mb": round(b.bytes / 2 ** 20, 1)} for c, b in list(self.buffers.items())}
