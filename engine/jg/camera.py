"""One camera of a counter: reads pictures in its own thread and keeps the newest one with its time.

Adapted from NetraIQ WorkPass desktop/engine/cabin_monitor.py `Camera` (netraiqv3 workpass-pi 8368f6e): RTSP over TCP
with decoding on the graphics card (D3D11), webcam (DirectShow), MJPEG stream, and a recorded file played at its real
speed (tests / evaluation). Changes: one instance per camera role (overhead / face), settings passed in, every
picture carries the time it arrived, and a file can loop (`loop: true`) for demos.

The password is never in the config: rtsp_url holds {password}, filled from <JG_HOME>/<role>.secret.
"""
from __future__ import annotations

import logging
import os
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp")   # before OpenCV opens a stream
import cv2  # noqa: E402
import numpy as np  # noqa: E402

log = logging.getLogger("camera")
ROT = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}


class Camera(threading.Thread):
    def __init__(self, role: str, cfg: dict, home: Path, accel: str = "auto"):
        super().__init__(daemon=True, name=f"cam-{role}")
        self.role, self.cfg, self.home, self.accel = role, cfg, Path(home), accel
        self.frame: np.ndarray | None = None
        self.ts = 0.0                       # time the newest picture arrived
        self.seq = 0
        self.error: str | None = None
        self.fps = 0.0
        self.ended = False                  # a file (not looping) played to the end
        self.hw = False
        self.tap = None                     # clip buffer: called with every picture and its time (recorder.py)
        self._n, self._t = 0, time.time()

    @property
    def size(self):
        return int(self.cfg.get("width", 960)), int(self.cfg.get("height", 540))

    def run(self):
        rot = ROT.get(int(self.cfg.get("rotate", 0) or 0))
        while not self.ended:
            try:
                src = self.cfg.get("source", "rtsp")
                gen = (self._file(self.cfg["path"], bool(self.cfg.get("loop"))) if src == "file" else self._rtsp() if src == "rtsp"
                       else self._webcam() if src == "webcam" else self._stream())
                for f in gen:
                    if rot is not None:
                        f = cv2.rotate(f, rot)
                    self.frame, self.ts, self.seq, self.error = f, time.time(), self.seq + 1, None
                    if self.tap is not None:
                        self.tap(f, self.ts)
                    self._n += 1
                    now = time.time()
                    if now - self._t >= 2:
                        self.fps, self._n, self._t = self._n / (now - self._t), 0, now
            except Exception as e:  # noqa: BLE001
                self.error = f"{self.role} camera: {e}"
                log.error(self.error)
                time.sleep(3)

    def fit(self, f):
        """The picture at the analysis size (only for pictures that are analysed or shown: resizing all 30 a second
        of every camera cost a processor core on an 8-camera site)."""
        w, h = self.size
        return f if (f.shape[1], f.shape[0]) == (w, h) else cv2.resize(f, (w, h), interpolation=cv2.INTER_AREA)

    def _url(self):
        url = str(self.cfg.get("rtsp_url") or "")
        if "{password}" in url:
            sec = self.home / f"{self.role}.secret"
            if not sec.exists():
                raise RuntimeError(f"{sec.name} missing (the app writes the camera password there)")
            url = url.replace("{password}", urllib.parse.quote(sec.read_text(encoding="utf-8").strip(), safe=""))
        return url

    def _rtsp(self):
        url = self._url()
        if "://" not in url and Path(url).is_file():
            yield from self._file(url, bool(self.cfg.get("loop", True)))   # a recording as the stream address: loops
            return
        cap = None
        if os.name == "nt" and self.accel not in ("cpu", "off", "false", "0"):
            cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG, [cv2.CAP_PROP_HW_ACCELERATION, cv2.VIDEO_ACCELERATION_ANY])
            if cap.isOpened():
                self.hw = int(cap.get(cv2.CAP_PROP_HW_ACCELERATION)) > 1
            else:
                cap.release()
                cap = None
        if cap is None:
            cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG)
        if not cap.isOpened():
            raise RuntimeError("cannot open the RTSP stream (check IP / password / camera online)")
        log.info("[ok]  %s camera open (video decoded on the %s)", self.role, "graphics card" if self.hw else "processor")
        try:
            while True:
                ok, f = cap.read()
                if not ok or f is None:
                    raise RuntimeError("RTSP stream ended")
                yield f
        finally:
            cap.release()

    def _file(self, path, loop=False):
        """A recording, played at its real speed; loops when asked, else the camera ends."""
        while True:
            cap = cv2.VideoCapture(str(path))
            if not cap.isOpened():
                raise RuntimeError(f"cannot open video file {path}")
            fps = cap.get(cv2.CAP_PROP_FPS) or 25
            t0, n = time.time(), 0
            log.info("REPLAY %s camera: %s (%.0f fps)", self.role, Path(path).name, fps)
            while True:
                ok, f = cap.read()
                if not ok:
                    break
                n += 1
                wait = t0 + n / fps - time.time()
                if wait > 0:
                    time.sleep(wait)
                yield f
            cap.release()
            if not loop:
                log.info("REPLAY %s camera: end of file", self.role)
                self.ended = True
                return

    def _webcam(self):
        dev = self.cfg.get("device", 0)
        dev = int(dev) if str(dev).isdigit() else str(dev)
        if os.name == "nt":
            cap = cv2.VideoCapture(dev if isinstance(dev, int) else f"video={dev}", cv2.CAP_DSHOW)
        else:
            cap = cv2.VideoCapture(dev)
        if not cap.isOpened():
            raise RuntimeError(f"cannot open webcam {dev} (in use by another program, or not connected)")
        w, h = self.size
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, w)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, h)
        log.info("[ok]  %s camera: webcam %s", self.role, dev)
        try:
            while True:
                ok, f = cap.read()
                if not ok or f is None:
                    raise RuntimeError("webcam stopped sending pictures")
                yield f
        finally:
            cap.release()

    def _stream(self):
        resp, buf = urllib.request.urlopen(self.cfg["stream_url"], timeout=10), b""
        while True:
            chunk = resp.read(32768)
            if not chunk:
                raise RuntimeError("stream ended")
            buf += chunk
            b = buf.rfind(b"\xff\xd9")
            a = buf.rfind(b"\xff\xd8", 0, b) if b != -1 else -1
            if a != -1 and b != -1:
                jpg, buf = buf[a:b + 2], buf[b + 2:]
                f = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
                if f is not None:
                    yield f
            elif len(buf) > 3_000_000:
                buf = buf[-500_000:]
