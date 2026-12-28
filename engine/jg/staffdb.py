"""Staff faces: who of the enrolled staff a face belongs to.

Extracted from NetraIQ WorkPass desktop/engine/alerts.py (_staff_load, _rank, _emb_disk_*), netraiqv3 workpass-pi
8368f6e, without the unknown-person alerts. Same files as WorkPass, so the app's Staff page works unchanged:
  STAFF_DIR/index.json             [{id, name, photos: [file, ...], refs: [...]}]  (written by the app)
  STAFF_DIR/_faces_<recogniser>.json  face data of each photo, shared by every counter's engine

FaceChecker runs face checks in its own thread (AuraFace takes ~0.2 s a face): the camera loops hand it person
crops and get the answer through a callback, so tracking never waits for a face.
"""
from __future__ import annotations

import json
import logging
import os
import queue
import threading
import time
from pathlib import Path

import cv2
import numpy as np

log = logging.getLogger("staff")


class StaffDB:
    def __init__(self, faces, staff_dir: Path, match=None, margin=None):
        self.faces = faces
        self.dir = Path(staff_dir)
        self.match = float(match if match is not None else faces.name_at)
        self.margin = float(margin if margin is not None else faces.margin)
        self.staff: list[tuple[str, str, np.ndarray]] = []      # (staff id, name, embedding): every photo
        self.cent: dict[str, tuple[str, np.ndarray]] = {}       # staff id -> (name, average face)
        self.sig = None
        self.version = 0                                        # +1 whenever the enrolled staff change
        self._cache: dict[tuple[str, float], np.ndarray | None] = {}
        self._busy = False
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ loading
    def refresh(self):
        """Reload when index.json changed (in the background; cheap to call often)."""
        idx = self.dir / "index.json"
        try:
            sig = idx.stat().st_mtime
        except OSError:
            with self._lock:
                if self.staff:
                    self.staff, self.cent, self.sig = [], {}, None
                    self.version += 1
            return
        if sig == self.sig or self._busy:
            return
        self._busy = True
        threading.Thread(target=self._load, args=(idx, sig), daemon=True, name="staff-faces").start()

    def _emb_file(self):
        return self.dir / f"_faces_{self.faces.kind}.json"

    def _disk_load(self):
        try:
            return {k: tuple(v) for k, v in json.loads(self._emb_file().read_text(encoding="utf-8")).items()}
        except (OSError, ValueError):
            return {}

    def _disk_save(self, disk):
        try:
            tmp = self._emb_file().with_suffix(f".{os.getpid()}.tmp")
            tmp.write_text(json.dumps(disk), encoding="utf-8")
            tmp.replace(self._emb_file())
        except OSError as e:
            log.warning("staff face data not saved: %s", e)

    def _load(self, idx, sig):
        t0 = time.time()
        try:
            people = json.loads(idx.read_text(encoding="utf-8"))
            disk = self._disk_load()
            out, new, missed = [], 0, []
            for s in people:
                for ph in s.get("photos", []) + s.get("refs", []):
                    path = self.dir / ph
                    try:
                        key = (str(path), path.stat().st_mtime)
                    except OSError:
                        continue
                    if key not in self._cache:
                        d = disk.get(ph)
                        if d is not None and abs(d[0] - key[1]) < 1e-3:
                            self._cache[key] = None if d[1] is None else np.asarray(d[1], np.float32)
                        else:
                            img = cv2.imread(str(path))
                            f = self.faces.best_in(img, 16) if img is not None else None
                            self._cache[key] = self.faces.embed(img, f) if f is not None else None
                            new += 1
                        disk[ph] = (key[1], None if self._cache[key] is None else [round(float(x), 5) for x in self._cache[key]])
                    if self._cache[key] is not None:
                        out.append((s["id"], s["name"], self._cache[key]))
                    else:
                        missed.append(f"{s['name']} ({ph})")
            if new:
                self._disk_save(disk)
            cent: dict[str, list] = {}
            for sid, name, g in out:
                cent.setdefault(sid, [name, []])[1].append(g)
            with self._lock:
                self.cent = {sid: (n, self.faces.template(v)) for sid, (n, v) in cent.items()}
                self.staff, self.sig = out, sig
                self.version += 1
            log.info("staff faces loaded: %d photos of %d people (%d new, %.1fs)", len(out), len(cent), new, time.time() - t0)
            if missed:
                log.warning("staff photos with no usable face: %s", ", ".join(missed))
        except (OSError, ValueError, KeyError) as e:
            log.warning("staff faces not loaded yet: %s", e)
        finally:
            self._busy = False

    # ------------------------------------------------------------------ matching
    def rank(self, vec):
        """[(score, staff id, name)] best first: half the closest photo, half the person's average face."""
        with self._lock:
            staff, cent = self.staff, self.cent
        per: dict[str, tuple[float, str]] = {}
        for sid, name, g in staff:
            c = float(vec @ g)
            if c > per.get(sid, (-1.0, ""))[0]:
                per[sid] = (c, name)
        out = []
        for sid, (c, n) in per.items():
            if sid in cent:
                c = 0.5 * c + 0.5 * float(vec @ cent[sid][1])
            out.append((c, sid, n))
        return sorted(out, reverse=True)

    def name_of(self, vec):
        """(staff id, name, score) when the face clearly belongs to one staff member, else None."""
        r = self.rank(vec)
        if not r:
            return None
        best = r[0]
        second = r[1][0] if len(r) > 1 else -1.0
        if best[0] >= self.match and best[0] - second >= self.margin:
            return best[1], best[2], round(best[0], 3)
        return None

    @property
    def empty(self):
        return not self.staff


class FaceChecker:
    """Background face checks: submit(key, crop) -> callback(key, result) with result =
    {"staff_id", "name", "score"} for a staff face, {"staff_id": None} for a good face of nobody enrolled, or
    nothing when no usable face was found in the crop."""

    def __init__(self, faces, db: StaffDB, callback, min_face_px=28, max_queue=8):
        self.faces, self.db, self.callback, self.min_face = faces, db, callback, min_face_px
        self.q: queue.Queue = queue.Queue(maxsize=max_queue)
        self.ms = 0.0
        threading.Thread(target=self._run, daemon=True, name="face-check").start()

    def submit(self, key, crop) -> bool:
        if crop is None or crop.size == 0:
            return False
        try:
            self.q.put_nowait((key, crop))
            return True
        except queue.Full:
            return False

    def _run(self):
        while True:
            key, crop = self.q.get()
            t = time.perf_counter()
            try:
                f = self.faces.best_in(crop, self.min_face)
                if f is None:
                    continue
                good, info = self.faces.quality(crop, f)
                if not good:
                    continue
                vec = self.faces.embed(crop, f)
                if vec is None:
                    continue
                hit = self.db.name_of(vec)
                res = {"staff_id": hit[0], "name": hit[1], "score": hit[2]} if hit else {"staff_id": None}
                res["face"] = info
                self.callback(key, res)
            except Exception as e:  # noqa: BLE001
                log.warning("face check failed: %s", e)
            finally:
                self.ms = 0.8 * self.ms + 0.2 * (time.perf_counter() - t) * 1000
