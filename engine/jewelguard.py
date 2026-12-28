#!/usr/bin/env python3
"""NetraIQ JewelGuard engine: one process per jewellery counter.

    JG_HOME=<counter folder> ENGINE_PORT=<port> ENGINE_TOKEN=<token> python engine/jewelguard.py

<JG_HOME>/counter.yaml (written by the app) overrides engine/counter.yaml. Camera passwords in
<JG_HOME>/overhead.secret and face.secret. Staff photos in STAFF_DIR (index.json, as the app writes it).
Logs in <JG_HOME>/logs/. Listens on 127.0.0.1 only; every request needs the token (header X-Engine-Token or ?k=).

M1: both cameras -> people + tracking + staff / customer + live view + PERF line.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

# math-library worker pools: cap them before numpy / cv2 / torch load (as WorkPass)
for _k, _v in (("OMP_NUM_THREADS", "2"), ("MKL_NUM_THREADS", "2"), ("OPENBLAS_NUM_THREADS", "1"),
               ("NUMEXPR_NUM_THREADS", "1"), ("OMP_WAIT_POLICY", "PASSIVE"), ("KMP_BLOCKTIME", "0")):
    os.environ.setdefault(_k, _v)
# never go online (Ultralytics would send usage events, check for updates and pip-install packages)
os.environ.setdefault("YOLO_OFFLINE", "true")
os.environ.setdefault("YOLO_AUTOINSTALL", "false")
os.environ.setdefault("YOLO_VERBOSE", "false")
os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")

import yaml  # noqa: E402

ENGINE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(ENGINE_DIR))


def merge(dst, src):
    for k, v in (src or {}).items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            merge(dst[k], v)
        else:
            dst[k] = v
    return dst


def load_config(home: Path) -> dict:
    cfg = yaml.safe_load((ENGINE_DIR / "counter.yaml").read_text(encoding="utf-8"))
    own = home / "counter.yaml"
    if own.exists():
        merge(cfg, yaml.safe_load(own.read_text(encoding="utf-8")) or {})
    return cfg


def setup_logging(home: Path, cfg: dict):
    d = home / cfg.get("log_dir", "logs")
    d.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(message)s", datefmt="%H:%M:%S",
                        handlers=[logging.StreamHandler(sys.stdout),
                                  logging.FileHandler(d / f"engine_{datetime.now():%Y%m%d}.log", encoding="utf-8")])
    for noisy in ("ultralytics", "werkzeug"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


class Engine:
    def __init__(self, home: Path, cfg: dict):
        import torch
        from jg.camera import Camera
        from jg.people import PeopleModel
        from jg.roles import RoleJudge
        from jg.worker import CamWorker

        self.log = logging.getLogger("jewelguard")
        self.home, self.cfg, self.t0 = home, cfg, time.time()
        torch.set_num_threads(int(cfg["analysis"].get("torch_threads", 2)))
        import cv2
        cv2.setNumThreads(1)
        m = cfg["models"]
        self.models_dir = Path(m.get("dir") or os.environ.get("JG_MODELS") or ENGINE_DIR / "models")
        from jg.people import enable_openvino_cache
        # compiled-model cache shared by all counters: next to the counter folders (writable), not in the program folder
        enable_openvino_cache(Path(os.environ.get("JG_OV_CACHE") or home.parent / "_openvino_cache"))
        self.faces = self._faces()
        self.workers: dict[str, CamWorker] = {}
        for role in ("overhead", "face"):
            cc = (cfg.get("cameras") or {}).get(role)
            if not cc:
                continue
            cam = Camera(role, cc, home, accel=m.get("accel", "auto"))
            model = PeopleModel(self.models_dir, m["pose"], ENGINE_DIR / "tracker.yaml", m.get("accel", "auto"),
                                m.get("imgsz", 640), m.get("person_conf", 0.3))
            r = cfg["roles"]
            judge = RoleJudge((cfg.get("zones") or {}).get(role) or {}, r.get("zone_votes", 9), r.get("zone_majority", 0.6),
                              r.get("name_votes", 2), r.get(f"{role}_anchor", "center" if role == "overhead" else "bottom"))
            self.workers[role] = CamWorker(role, cam, model, judge, cfg, self.faces)
        if "overhead" not in self.workers:
            raise SystemExit("counter.yaml: cameras.overhead is required")

    def _faces(self):
        if not self.cfg["roles"].get("staff_faces", True):
            self.log.info("[off] staff face recognition (roles.staff_faces: false)")
            return None
        staff_dir = os.environ.get("STAFF_DIR")
        if not staff_dir:
            self.log.info("[off] staff face recognition: no STAFF_DIR (started without the app)")
            return None
        try:
            from jg.faces import FaceModel
            from jg.staffdb import FaceChecker, StaffDB
            fm = FaceModel(self.models_dir.parent if self.models_dir.name == "models" else self.models_dir,
                           prefer=self.cfg.get("faces", {}).get("recogniser", "auraface"))
            db = StaffDB(fm, Path(staff_dir))
            db.refresh()
            chk = FaceChecker(fm, db, self._face_done, min_face_px=int(self.cfg["roles"].get("min_face_px", 28)))
            self.log.info("[ok]  staff faces: %s recogniser, staff folder %s", fm.kind, staff_dir)
            return chk
        except Exception as e:  # noqa: BLE001
            self.log.warning("[--]  staff face recognition NOT available: %s", str(e).splitlines()[0][:160])
            return None

    def _face_done(self, key, res):
        role, tid = key
        w = self.workers.get(role)
        if w is not None:
            w.face_result(tid, res)

    def start(self):
        for w in self.workers.values():
            w.cam.start()
            w.start()
        threading.Thread(target=self._housekeeping, daemon=True, name="housekeeping").start()
        self.log.info("STARTUP counter '%s' running: %s (%.0fs after launch)", self.cfg["counter"].get("name"),
                      ", ".join(self.workers), time.time() - self.t0)

    def _housekeeping(self):
        import psutil
        proc = psutil.Process()
        proc.cpu_percent(None)
        every = float(self.cfg.get("perf_every_s", 60))
        last = time.time()
        while True:
            time.sleep(5)
            if self.faces is not None:
                self.faces.db.refresh()
            if time.time() - last < every:
                continue
            el, last = time.time() - last, time.time()
            parts = []
            for role, w in self.workers.items():
                p = w.perf
                tm = sorted(p["track_ms"])
                med = tm[len(tm) // 2] if tm else 0
                parts.append(f"{role}: cam {w.cam.fps:.1f} fps, ai {p['n'] / el:.1f} fps, people {med:.0f} ms, "
                             f"work {1000 * p['busy'] / max(1, p['n']):.0f} ms/pic, gap {p['gap']:.1f}s, tracks {len(w.tracks)}")
                p.update(n=0, busy=0.0, gap=0.0)
            mem = proc.memory_info().rss / 2 ** 20
            face = f", face {self.faces.ms:.0f} ms" if self.faces is not None else ""
            self.log.info("PERF  %s | memory %.0f MB, processor %.0f%%%s", " | ".join(parts), mem, proc.cpu_percent(None), face)

    def state(self) -> dict:
        import psutil
        out = {"counter": self.cfg["counter"], "uptime_s": round(time.time() - self.t0),
               "memory_mb": round(psutil.Process().memory_info().rss / 2 ** 20),
               "staff_faces": None if self.faces is None else {"enrolled": len({s[0] for s in self.faces.db.staff}),
                                                               "recogniser": self.faces.faces.kind},
               "cameras": {}}
        for role, w in self.workers.items():
            f = w.cam.frame
            out["cameras"][role] = {
                "ok": f is not None and w.cam.error is None and time.time() - w.cam.ts < 5,
                "error": w.cam.error, "ended": w.cam.ended, "size": None if f is None else [f.shape[1], f.shape[0]],
                "camera_fps": round(w.cam.fps, 1), "ai_fps": round(w.fps, 1), "device": w.model.where,
                "zones": w.judge.zones, "people": w.people()}
        return out


def make_api(eng: Engine):
    from flask import Flask, Response, abort, jsonify, request
    app = Flask("jewelguard")
    token = os.environ.get("ENGINE_TOKEN", "")

    @app.before_request
    def _check():
        if token and request.headers.get("X-Engine-Token") != token and request.args.get("k") != token:
            abort(403)

    def worker():
        w = eng.workers.get(request.args.get("cam", "overhead"))
        if w is None:
            abort(404)
        return w

    def jpg(b):
        return Response(b, mimetype="image/jpeg", headers={"Cache-Control": "no-store"}) if b else Response(status=503)

    @app.route("/api/state")
    def state():
        return jsonify(eng.state())

    @app.route("/view.jpg")
    def view():
        return jpg(worker().view_jpg)

    @app.route("/frame.jpg")
    def frame():
        return jpg(worker().raw_jpg)

    @app.route("/video")
    def video():
        w = worker()

        def gen():
            last = None
            while True:
                b = w.view_jpg
                if b is not None and b is not last:
                    last = b
                    yield b"--f\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(b)).encode() + b"\r\n\r\n" + b + b"\r\n"
                time.sleep(0.05)
        return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=f")

    @app.route("/health")
    def health():
        return jsonify(ok=True)

    return app


def main():
    ap = argparse.ArgumentParser(description="JewelGuard engine (one counter)")
    ap.add_argument("--home", default=os.environ.get("JG_HOME"), help="counter folder (default: JG_HOME)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("ENGINE_PORT") or 0) or 8101)
    ap.add_argument("--seconds", type=float, default=0, help="test run: stop after N seconds and print the state")
    a = ap.parse_args()
    home = Path(a.home or ENGINE_DIR / "_dev_counter").resolve()
    home.mkdir(parents=True, exist_ok=True)
    cfg = load_config(home)
    setup_logging(home, cfg)
    eng = Engine(home, cfg)
    eng.start()
    if a.seconds:
        time.sleep(a.seconds)
        print(json.dumps(eng.state(), indent=1))
        os._exit(0)
    make_api(eng).run(host=os.environ.get("ENGINE_HOST", "127.0.0.1"), port=a.port, threaded=True)


if __name__ == "__main__":
    main()
