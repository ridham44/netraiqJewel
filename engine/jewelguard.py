#!/usr/bin/env python3
"""NetraIQ JewelGuard engine: ALL the shop's cameras in one process (jg/site.py).

    JG_HOME=<site folder> ENGINE_PORT=<port> ENGINE_TOKEN=<token> python engine/jewelguard.py

<JG_HOME>/site.yaml (written by the app) overrides engine/site.yaml. Camera passwords in <JG_HOME>/<camera id>.secret.
Staff photos in STAFF_DIR (index.json, as the app writes it). Logs in <JG_HOME>/logs/.
Listens on 127.0.0.1 only; every request needs the token (header X-Engine-Token or ?k=).
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import sys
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
        if isinstance(v, dict) and isinstance(dst.get(k), dict) and k not in ("cameras", "counters"):
            merge(dst[k], v)
        else:
            dst[k] = v
    return dst


def from_counter_yaml(c: dict) -> dict:
    """The app's current per-counter folder (counter.yaml: one counter, cameras 'overhead' / 'face') as a site config
    with those two cameras (ids 'overhead' / 'face', so overhead.secret / face.secret and /video?cam=overhead still
    work). Until the app writes site.yaml itself."""
    k = c.get("counter") or {"id": "counter", "name": "Counter"}
    zones = c.get("zones") or {}
    cams = {}
    for role in ("overhead", "face"):
        cc = (c.get("cameras") or {}).get(role)
        if cc:
            cams[role] = {**cc, "role": role, "name": cc.get("name") or f"{k.get('name', 'Counter')} {role}",
                          "zones": {k["id"]: zones.get(role) or {}}}
    out = {k2: v for k2, v in c.items() if k2 not in ("counter", "cameras", "zones")}
    return {**out, "site": {"name": k.get("name")}, "cameras": cams, "counters": {k["id"]: {"name": k.get("name", k["id"])}}}


def load_config(home: Path) -> dict:
    cfg = yaml.safe_load((ENGINE_DIR / "site.yaml").read_text(encoding="utf-8"))
    own, old = home / "site.yaml", home / "counter.yaml"
    if own.exists():
        merge(cfg, yaml.safe_load(own.read_text(encoding="utf-8")) or {})
    elif old.exists():
        merge(cfg, from_counter_yaml(yaml.safe_load(old.read_text(encoding="utf-8")) or {}))
    return cfg


def setup_logging(home: Path, cfg: dict):
    d = home / cfg.get("log_dir", "logs")
    d.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s  %(message)s", datefmt="%H:%M:%S",
                        handlers=[logging.StreamHandler(sys.stdout),
                                  logging.FileHandler(d / f"engine_{datetime.now():%Y%m%d}.log", encoding="utf-8")])
    for noisy in ("ultralytics", "werkzeug"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def make_api(site):
    from flask import Flask, Response, abort, jsonify, request
    app = Flask("jewelguard")
    token = os.environ.get("ENGINE_TOKEN", "")

    @app.before_request
    def _check():
        if token and request.headers.get("X-Engine-Token") != token and request.args.get("k") != token:
            abort(403)

    def cam():
        cs = site.cams.get(request.args.get("cam", ""))
        if cs is None:
            abort(404)
        return cs

    def jpg(b):
        return Response(b, mimetype="image/jpeg", headers={"Cache-Control": "no-store"}) if b else Response(status=503)

    @app.route("/api/state")
    def state():
        return jsonify(site.state())

    @app.route("/view.jpg")
    def view():
        return jpg(site.watch(cam()).view_jpg)

    @app.route("/frame.jpg")
    def frame():
        return jpg(cam().raw_jpg())

    @app.route("/video")
    def video():
        cs = cam()

        def gen():
            last = None
            while True:
                b = site.watch(cs).view_jpg
                if b is not None and b is not last:
                    last = b
                    yield b"--f\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(b)).encode() + b"\r\n\r\n" + b + b"\r\n"
                time.sleep(0.05)
        return Response(gen(), mimetype="multipart/x-mixed-replace; boundary=f")

    @app.route("/api/clip", methods=["POST"])
    def clip():
        """Save the last seconds of a counter now: {counter, by}. The event file appears when the clips are written."""
        b = request.get_json(silent=True) or {}
        k = str(b.get("counter", ""))
        if k not in site.counter_names:
            abort(404)
        by = str(b.get("by") or "").strip()[:60]
        eid, wait = site.evidence.save(k, detail=f"Saved by {by}." if by else None)
        return jsonify(id=eid, ready_in_s=wait)

    @app.route("/health")
    def health():
        return jsonify(ok=True)

    return app


def main():
    ap = argparse.ArgumentParser(description="JewelGuard site engine (all cameras)")
    ap.add_argument("--home", default=os.environ.get("JG_HOME"), help="site folder (default: JG_HOME)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("ENGINE_PORT") or 0) or 8101)
    ap.add_argument("--seconds", type=float, default=0, help="test run: stop after N seconds and print the state")
    a = ap.parse_args()
    home = Path(a.home or ENGINE_DIR / "_dev_site").resolve()
    home.mkdir(parents=True, exist_ok=True)
    cfg = load_config(home)
    setup_logging(home, cfg)
    from jg.site import Site
    site = Site(home, cfg, ENGINE_DIR)
    site.start()
    if a.seconds:
        time.sleep(a.seconds)
        print(json.dumps(site.state(), indent=1))
        os._exit(0)
    make_api(site).run(host=os.environ.get("ENGINE_HOST", "127.0.0.1"), port=a.port, threaded=True)


if __name__ == "__main__":
    main()
