"""The site engine: ALL the shop's cameras in one process on the client PC.

    cameras (N threads, newest picture each)
        -> scheduler: which camera's picture to analyse next (earliest due first; each camera has a target rate by
           role: overhead 8/s, face 4/s, wide 3/s; cameras where nothing moves and nobody is in view are skipped)
        -> workers: one person model per device (Intel graphics + processor; measured on an i9-9880H + UHD 630:
           ~20 + ~9 pictures/s, so ~29 pictures/s shared by all cameras)
        -> per camera: tracker, zones, floor point, appearance (camstate.py)
        -> fusion: one shop-wide person per real person (G1, G2, ...), staff / customer decided once for everyone
        -> face checks (staff names) in the background, live views, state for the app
When the cameras ask for more than the PC can do, every camera slows down in proportion (earliest-due-first), and
the PERF line says so (demand vs done).
"""
from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path

from .camera import Camera
from .camstate import CameraState
from .fusion import Fusion
from .people import PoseDetector, devices, enable_openvino_cache

log = logging.getLogger("site")


class Worker(threading.Thread):
    def __init__(self, site, detector, late=0.0):
        super().__init__(daemon=True, name=f"ai-{detector.device}")
        self.site, self.det = site, detector
        self.late = late                   # take only pictures this much overdue (the processor helps when the graphics chip cannot keep up)
        self.n, self.busy_s = 0, 0.0

    def run(self):
        while True:
            j = self.site.jewellery            # a tray is being counted on the processor: leave it the cores
            job = self.site.next_job(1.0 if self.late and j is not None and j.is_counting else self.late)
            if job is None:
                time.sleep(0.005)
                continue
            cs, frame, seq = job
            t0 = time.time()
            try:
                frame = cs.cam.fit(frame)
                r = self.det.detect(frame)
                cs.track_ms.append(self.det.ms)
                cs.process(r, frame, t0, self.site.fusion, self.site.flock, self.site.faces, self.site.appearance)
            except Exception as e:  # noqa: BLE001
                log.exception("%s: analysis failed: %s", cs.name, e)
            finally:
                self.site.done(cs, seq, t0)
            self.n += 1
            self.busy_s += time.time() - t0


class Site:
    def __init__(self, home: Path, cfg: dict, engine_dir: Path):
        import cv2
        import torch
        self.home, self.cfg, self.t0 = home, cfg, time.time()
        a, m, r = cfg.get("analysis", {}), cfg.get("models", {}), cfg.get("roles", {})
        torch.set_num_threads(int(a.get("torch_threads", 2)))
        cv2.setNumThreads(1)
        self.models_dir = Path(m.get("dir") or os.environ.get("JG_MODELS") or engine_dir / "models")
        enable_openvino_cache(Path(os.environ.get("JG_OV_CACHE") or home.parent / "_openvino_cache"), int(a.get("cpu_threads", 4)))
        self.counter_names = {k: (v or {}).get("name", k) for k, v in (cfg.get("counters") or {}).items()}
        self.flock = threading.Lock()                     # fusion (shared by all workers)
        self.slock = threading.Lock()                     # scheduler
        self.view_every = 1.0 / max(0.5, float(a.get("view_fps", 5)))
        self.idle_check = float(a.get("idle_check_s", 1.0))
        self.appearance_model = None
        self.appearance = self._appearance()
        self.fusion = Fusion(link_m=float(a.get("link_m", 1.0)),
                             similarity=self.appearance_model.similarity if self.appearance else None)
        self.faces = self._faces(r)
        self.cams: dict[str, CameraState] = {}
        for cid, cc in (cfg.get("cameras") or {}).items():
            if not cc:
                continue
            cam = Camera(str(cid), cc, home, accel=m.get("accel", "auto"))
            self.cams[str(cid)] = CameraState(str(cid), cc, cam, engine_dir / "tracker.yaml", r, a)
        if not self.cams:
            raise SystemExit("site.yaml: no cameras")
        devs = devices(a.get("devices", "auto"))
        gpu = any(d.startswith("xpu") for d in devs)
        self.workers = [Worker(self, PoseDetector(self.models_dir, m.get("pose", "yolo11n-pose.pt"), d, m.get("imgsz", 640),
                                                  m.get("person_conf", 0.3)), 0.12 if gpu and d == "cpu" else 0.0) for d in devs]
        self._last_view: dict[str, float] = {}
        from .evidencewriter import Evidence
        self.evidence = Evidence(self, cfg.get("counters") or {}, cfg.get("clips") or {})
        self.jewellery = self._jewellery(m, cfg.get("jewellery") or {}, devs)

    # ------------------------------------------------------------------ optional parts
    def _appearance(self):
        p = self.models_dir / "reid" / "person_reid_youtu_2021nov.onnx"
        if not self.cfg.get("analysis", {}).get("appearance", True) or not p.exists():
            log.info("[off] appearance matching between cameras (floor positions only)")
            return None
        try:
            from .appearance import Appearance, AppearanceQueue
            ap = Appearance(p)
            log.info("[ok]  appearance matching between cameras (in the background)")
            self.appearance_model = ap
            return AppearanceQueue(ap, self._appearance_done)
        except Exception as e:  # noqa: BLE001
            log.warning("[--]  appearance matching NOT available: %s", e)
            return None

    def _appearance_done(self, key, feat):
        with self.flock:
            self.fusion.appearance(key[0], key[1], feat)

    def _jewellery(self, m, j, devs):
        if not j.get("on", True) or not any(cs.role == "overhead" for cs in self.cams.values()):
            log.info("[off] jewellery detection%s", "" if j.get("on", True) is False else ": no overhead camera")
            return None
        try:
            from .pieces import PieceEngine
            dev = str(j.get("device", "auto"))
            pe = PieceEngine(self, m, j, devs[0] if dev == "auto" else dev)
            pe.on_tray = self.evidence.tray
            return pe
        except Exception as e:  # noqa: BLE001
            log.warning("[--]  jewellery detection NOT available: %s", str(e).splitlines()[0][:200])
            return None

    def _faces(self, r):
        staff_dir = os.environ.get("STAFF_DIR")
        if not r.get("staff_faces", True) or not staff_dir:
            log.info("[off] staff face recognition%s", "" if staff_dir else ": no STAFF_DIR (started without the app)")
            return None
        try:
            from .faces import FaceModel
            from .staffdb import FaceChecker, StaffDB
            fm = FaceModel(self.models_dir.parent if self.models_dir.name == "models" else self.models_dir,
                           prefer=self.cfg.get("faces", {}).get("recogniser", "auraface"))
            db = StaffDB(fm, Path(staff_dir))
            db.refresh()
            log.info("[ok]  staff faces: %s recogniser", fm.kind)
            return FaceChecker(fm, db, self._face_done, min_face_px=int(r.get("min_face_px", 28)))
        except Exception as e:  # noqa: BLE001
            log.warning("[--]  staff face recognition NOT available: %s", str(e).splitlines()[0][:160])
            return None

    def _face_done(self, key, res):
        cid, tid = key
        cs = self.cams.get(cid)
        if cs is not None:
            cs.face_result(tid, res, self.fusion, self.flock)

    # ------------------------------------------------------------------ scheduler
    def next_job(self, late=0.0):
        """The camera whose next picture is due first (and is new, and not being analysed)."""
        now = time.time()
        with self.slock:
            best = None
            for cs in self.cams.values():
                f, seq = cs.cam.frame, cs.cam.seq
                if cs.busy or f is None or seq == cs.done_seq or now < cs.next_due + late:
                    continue
                if best is None or cs.next_due < best.next_due:
                    best = cs
            if best is None:
                return None
            frame, seq = best.cam.frame, best.cam.seq
            if now - best.last_infer < self.idle_check and best.quiet(frame, now):
                best.done_seq, best.next_due = seq, now + 0.2         # nothing moves, nobody there: skip the model
                self._view(best, frame, now)
                return None                                    # the next poll (5 ms) takes another camera
            best.busy = True
            return best, frame, seq

    def done(self, cs, seq, started):
        with self.slock:
            cs.busy, cs.done_seq, cs.last_infer = False, seq, started
            # (weighted fair share: lateness is measured against the slowest camera, not the clock, so in overload the
            # cameras keep their 8 : 4 : 3 proportion; when the PC has spare time all simply run at their targets)
            active = [c for c in self.cams.values() if not c.idle] or [cs]
            cs.next_due = max(cs.next_due + 1.0 / cs.target_fps, min(c.next_due for c in active))
            behind = time.time() - 0.5 - min(c.next_due for c in active)
            if behind > 0:                        # never save up more than half a second of lateness: all move on together,
                for c in active:                  # else cameras would run above their target for ever to "catch up"
                    c.next_due += behind
        self._view(cs, cs.cam.frame, time.time())

    def _view(self, cs, frame, now):
        if frame is None or now - cs.wanted > 10 or now - self._last_view.get(cs.id, 0) < self.view_every:
            return                                     # nobody is watching this camera: no drawing, no JPEG
        self._last_view[cs.id] = now
        self._draw(cs, frame)

    def _draw(self, cs, frame):
        j, trays = self.jewellery, []
        if j is not None and cs.id in j.views:
            for c in cs.own_zones:
                for t in j.trays(c):
                    if t["tray"]:
                        trays.append(f"Tray: about {t['tray']['count_now']} pieces (out with {t['tray']['count_out']})")
        cs.render(cs.cam.fit(frame), self.fusion, self.flock, self.counter_names,
                  j.pieces(cs.id) if j else (), j.hands_now(cs.id) if j else (), trays)

    # ------------------------------------------------------------------ run
    def start(self):
        for cs in self.cams.values():
            cs.cam.start()
        for w in self.workers:
            w.start()
        if self.jewellery is not None:
            self.jewellery.start()
        threading.Thread(target=self._housekeeping, daemon=True, name="housekeeping").start()
        log.info("STARTUP site running: %d cameras (%s), workers: %s (%.0fs after launch)", len(self.cams),
                 ", ".join(f"{c.name}={c.role}" for c in self.cams.values()), ", ".join(w.det.where for w in self.workers), time.time() - self.t0)

    def _housekeeping(self):
        import psutil
        proc = psutil.Process()
        proc.cpu_percent(None)
        every, last = float(self.cfg.get("perf_every_s", 60)), time.time()
        while True:
            time.sleep(5)
            with self.flock:
                self.fusion.sweep()
            if self.faces is not None:
                self.faces.db.refresh()
            if time.time() - last < every:
                continue
            el, last = time.time() - last, time.time()
            ws = " ".join(f"{w.det.device} {w.n / el:.1f}/s {w.det.ms:.0f}ms" for w in self.workers)
            for w in self.workers:
                w.n, w.busy_s = 0, 0.0
            cams = " | ".join(f"{c.name}: cam {c.cam.fps:.0f} ai {c.ai_fps:.1f}/{c.target_fps:.0f}{' idle' if c.idle else ''} tracks {len(c.tracks)}"
                              for c in self.cams.values())
            demand = sum(0 if c.idle else c.target_fps for c in self.cams.values())
            done = sum(c.ai_fps for c in self.cams.values())
            log.info("PERF  workers: %s | demand %.0f/s done %.1f/s | people %d | memory %.0f MB, processor %.0f%% | %s",
                     ws, demand, done, len(self.fusion.people), proc.memory_info().rss / 2 ** 20, proc.cpu_percent(None), cams)
            buf = self.evidence.info()
            j = self.jewellery.perf() if self.jewellery else (0, 0, 0)
            log.info("PERF  jewellery: %.1f looks/s, %.0f ms each | tray count %.0f ms | clip buffers %.0f MB (%s)", j[0] / el, j[1], j[2],
                     sum(b["mb"] for b in buf.values()), ", ".join(f"{n}: {b['from']}" for n, b in buf.items()) or "none")

    def state(self):
        import psutil
        now = time.time()
        cams = {}
        for cid, cs in self.cams.items():
            f = cs.cam.frame
            w, h = cs.cam.size                              # boxes are in the analysed (fitted) picture
            cams[cid] = {"name": cs.name, "role": cs.role, "ok": f is not None and cs.cam.error is None and now - cs.cam.ts < 5,
                         "error": cs.cam.error, "ended": cs.cam.ended, "size": None if f is None else [w, h],
                         "camera_fps": round(cs.cam.fps, 1), "ai_fps": round(cs.ai_fps, 1), "target_fps": cs.target_fps, "idle": cs.idle,
                         "floor": cs.floor is not None, "zones": {k: v for k, v in cs.own_zones.items()},
                         "people": cs.people(self.fusion, self.flock, w, h),
                         "pieces": self.jewellery.pieces(cid) if self.jewellery else []}
        people, counters = [], {k: {"name": n, "staff_now": 0, "customers_now": 0, "people": [],
                                 "trays": self.jewellery.trays(k) if self.jewellery else []} for k, n in self.counter_names.items()}
        with self.flock:
            for gp in self.fusion.people.values():
                if now - gp.last > 2.0:
                    continue
                where = sorted({t["counter"] for c in cams.values() for t in c["people"] if t["gid"] == gp.gid and t["counter"]})
                fl = gp.floor(now)
                people.append({"gid": gp.gid, "role": gp.role, "reason": gp.reason, "name": gp.face_name, "cameras": sorted(gp.members),
                               "counters": where, "floor": [round(fl[0], 2), round(fl[1], 2)] if fl else None, "seconds": round(now - gp.first, 1)})
                for c in where:
                    if c in counters:
                        counters[c]["staff_now" if gp.role == "staff" else "customers_now"] += 1
                        counters[c]["people"].append(gp.gid)
        demand = sum(0 if c.idle else c.target_fps for c in self.cams.values())
        return {"site": self.cfg.get("site", {}), "uptime_s": round(now - self.t0),
                "memory_mb": round(psutil.Process().memory_info().rss / 2 ** 20),
                "staff_faces": None if self.faces is None else {"enrolled": len({s[0] for s in self.faces.db.staff}), "recogniser": self.faces.faces.kind},
                "appearance": self.appearance is not None, "jewellery": self.jewellery.info() if self.jewellery else None,
                "clip_buffers": self.evidence.info(),
                "workers": [{"device": w.det.device, "where": w.det.where, "ms": round(w.det.ms)} for w in self.workers],
                "capacity": {"demand_fps": round(demand, 1), "done_fps": round(sum(c.ai_fps for c in self.cams.values()), 1)},
                "cameras": cams, "people": sorted(people, key=lambda p: p["gid"]), "counters": counters}

    def watch(self, cs):
        """Someone looks at this camera's live view: keep drawing it (for 10 s), and draw one now if there is none."""
        now = time.time()
        cs.wanted = now
        if cs.view_jpg is None and cs.cam.frame is not None:
            self._last_view[cs.id] = now
            self._draw(cs, cs.cam.frame)
        return cs
