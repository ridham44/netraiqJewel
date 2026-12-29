"""The last seconds of a camera, always in memory, and clips cut out of them when something happens.

  PacketBuffer  RTSP cameras: a second connection to the same stream, the camera's own compressed video, not decoded
                (OpenCV's FFmpeg): full rate and quality, almost no processor time, ~20-40 MB per camera
  FrameBuffer   webcams, picture streams, recordings, and cameras that refuse a second connection: JPEG pictures of the
                analysed stream, 8 a second

Clips are H.264 MP4, so they play in the app on any PC: an H.264 camera's video is copied unchanged (mp4copy.py);
H.265 cameras and pictures are written with Windows' own encoder (Media Foundation; it makes big files, so these are
at most 1280 wide and 12.5 pictures a second. Setting the cameras to H.264 gives the best evidence).

take(t0, t1) grabs the moment out of the buffer at once and returns write(dest), which may run later.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from collections import deque
from pathlib import Path

import cv2

from . import mp4copy

log = logging.getLogger("clips")
MAX_W = 1280


class FrameBuffer:
    kind = "pictures"

    def __init__(self, keep_s, fps=8.0, width=1280, quality=80):
        self.keep, self.gap, self.width, self.q = keep_s, 1.0 / fps, width, quality
        self.items: deque = deque()
        self.lock, self.next = threading.Lock(), 0.0

    def add(self, frame, ts):
        """Called by the camera thread for every picture."""
        if ts < self.next:
            return
        self.next = max(self.next + self.gap, ts - self.gap)          # an even rate, also when the camera's is not a multiple
        h, w = frame.shape[:2]
        if w > self.width:
            frame = cv2.resize(frame, (self.width, round(h * self.width / w)), interpolation=cv2.INTER_AREA)
        ok, j = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, self.q])
        if ok:
            with self.lock:
                self.items.append((ts, j))
                while self.items and self.items[0][0] < ts - self.keep:
                    self.items.popleft()

    @property
    def bytes(self):
        with self.lock:
            return sum(len(j) for _, j in self.items)

    def take(self, t0, t1):
        """-> write(dest) -> (start time, seconds) of the clip written, or None when there are no pictures of that time."""
        with self.lock:
            part = [(t, j) for t, j in self.items if t0 <= t <= t1]
        if len(part) < 2:
            return lambda dest: None
        return lambda dest: _encode((cv2.imdecode(j, cv2.IMREAD_COLOR) for _, j in part), len(part), part[0][0], part[-1][0], dest)

    def write(self, t0, t1, dest):
        return self.take(t0, t1)(dest)


class PacketBuffer(threading.Thread):
    kind = "camera video"

    def __init__(self, name, url, keep_s, rotate=None, on_fail=None):
        super().__init__(daemon=True, name=f"buf-{name}")
        self.cam, self.url, self.keep, self.rotate, self.on_fail = name, url, keep_s, rotate, on_fail
        self.items: deque = deque()                       # (time, key frame?, bytes, stream position); starts at a key frame
        self.head, self.codec, self.size, self.lock, self.fails = b"", "", (0, 0), threading.Lock(), 0

    def run(self):
        while True:
            try:
                self._read()
            except Exception as e:  # noqa: BLE001     (never log the address: it holds the password)
                log.warning("%s: video buffer: %s", self.cam, str(e).replace(self.url, "<address>"))
            self.fails += 1
            if self.fails == 3 and self.on_fail:
                self.on_fail()
            time.sleep(min(30, 3 * self.fails))

    def _read(self):
        cap = cv2.VideoCapture(self.url, cv2.CAP_FFMPEG, [cv2.CAP_PROP_FORMAT, -1])
        if not cap.isOpened():
            raise RuntimeError("the camera refused a second video connection")
        try:
            codec = int(cap.get(cv2.CAP_PROP_FOURCC)).to_bytes(4, "little").decode("latin-1").lower()
            codec = "h264" if codec in ("h264", "avc1") else "hevc" if codec in ("hevc", "hvc1", "hev1", "h265") else codec
            if codec not in ("h264", "hevc"):
                raise RuntimeError(f"video format {codec!r} not supported by the buffer")
            with self.lock:
                self.items.clear()                                   # a new connection: old packets cannot be joined to it
                self.codec, self.head, self.size = codec, b"", (int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
            n = 0
            while True:
                ok, d = cap.read()
                if not ok or d is None:
                    raise RuntimeError("video stream ended")
                now, key = time.time(), bool(cap.get(cv2.CAP_PROP_LRF_HAS_KEY_FRAME))
                if n == 0:
                    ok, ex = cap.retrieve(None, int(cap.get(cv2.CAP_PROP_CODEC_EXTRADATA_INDEX)))
                    ex = ex.tobytes() if ok and ex is not None else b""
                    self.head = ex if ex[:3] == b"\0\0\1" or ex[:4] == b"\0\0\0\1" else b""     # (MP4 files give another format)
                n += 1
                self.fails = 0 if n > 100 else self.fails
                with self.lock:
                    if self.items or key:
                        self.items.append((now, key, d.tobytes(), cap.get(cv2.CAP_PROP_PTS)))
                    # drop whole key-frame groups that are older than wanted
                    while len(self.items) > 1:
                        i = next((k for k in range(1, len(self.items)) if self.items[k][1]), None) if self.items[0][0] < now - self.keep else None
                        if i is None or self.items[i][0] > now - self.keep:
                            break
                        for _ in range(i):
                            self.items.popleft()
        finally:
            cap.release()

    @property
    def bytes(self):
        with self.lock:
            return sum(len(x[2]) for x in self.items)

    def take(self, t0, t1):
        with self.lock:
            items, head, codec, size = list(self.items), self.head, self.codec, self.size
        start = max((i for i, x in enumerate(items) if x[1] and x[0] <= t0), default=0)
        part = [x for x in items[start:] if x[0] <= t1]
        return lambda dest: self._write(part, head, codec, size, t0, dest) if len(part) >= 2 else None

    def _write(self, part, head, codec, size, t0, dest: Path):
        in_order = all(a[3] <= b[3] for a, b in zip(part, part[1:]))
        if codec == "h264" and in_order and self.rotate is None:              # the camera's own video, from the key frame before t0
            fps = min(120.0, max(1.0, (len(part) - 1) / max(0.1, part[-1][0] - part[0][0])))
            n = mp4copy.write(dest, head, [(x[2], x[1]) for x in part], fps, size)
            return (part[0][0], round(n / fps, 2)) if n else None
        # H.265 (not every PC can play it), turned cameras, B-frames: decoded and written again, smaller
        tmp = dest.with_suffix("." + codec)
        try:
            with open(tmp, "wb") as f:
                f.write(head)
                for x in part:
                    f.write(x[2])
            cap = cv2.VideoCapture(str(tmp), cv2.CAP_FFMPEG)
            want = [x[0] >= t0 for x in part]
            rate = sum(want) / max(0.1, part[-1][0] - max(t0, part[0][0]))
            skip = max(1, round(rate / 12.5))
            chosen = [w and i % skip == 0 for i, w in enumerate(want)]
            times = [x[0] for x, c in zip(part, chosen) if c]
            if len(times) < 2:
                return None

            def frames():
                for c in chosen:                          # one packet = one picture
                    if not cap.grab():
                        return
                    if c:
                        ok, f = cap.retrieve()
                        if ok:
                            yield f if self.rotate is None else cv2.rotate(f, self.rotate)
            try:
                return _encode(frames(), len(times), times[0], times[-1], dest)
            finally:
                cap.release()
        finally:
            tmp.unlink(missing_ok=True)

    def write(self, t0, t1, dest):
        return self.take(t0, t1)(dest)


def _encode(frames, n, first, last, dest: Path):
    """Pictures -> H.264 MP4 at their real average rate (Windows Media Foundation)."""
    fps = min(60.0, max(1.0, (n - 1) / max(0.1, last - first)))
    w = None
    part, done = dest.with_name(dest.stem + ".part.mp4"), 0
    try:
        for f in frames:
            h0, w0 = f.shape[:2]
            if w is None:
                k = min(1.0, MAX_W / w0)
                size = (int(w0 * k) // 2 * 2, int(h0 * k) // 2 * 2)     # H.264 needs even sizes
                w = cv2.VideoWriter(str(part), cv2.CAP_MSMF, cv2.VideoWriter_fourcc(*"H264"), fps, size)
                if not w.isOpened():
                    raise RuntimeError("Windows' H.264 encoder is not available (Windows N edition: install the Media Feature Pack)")
            w.write(f if (w0, h0) == size else cv2.resize(f, size, interpolation=cv2.INTER_AREA))
            done += 1
    finally:
        if w is not None:
            w.release()
    if done < 2:
        part.unlink(missing_ok=True)
        return None
    os.replace(part, dest)
    return first, round(done / fps, 2)
