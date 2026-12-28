"""One person, many cameras: the shop's cameras (overhead, face, corners, middle) each track people on their own; this
joins the tracks that are the same person into one shop-wide person (G1, G2, ...), so staff / customer, the face and
the evidence follow the person from camera to camera.

Two clues, used together:
  floor position  each camera can be calibrated with 4 points on the floor whose positions in metres are known
                  (e.g. the corners of a counter or of floor tiles): then every person's place in that picture maps
                  to the shop floor (a homography). Two tracks at the same floor spot at the same time = same person.
                  Overhead cameras use the body centre (seen from above), the others the feet.
  appearance      body + clothing-colour features (appearance.py): used to confirm a floor match, and alone for
                  cameras without calibration (weaker: two people in similar clothes can be confused).
A person cannot be in one camera twice, so a global person takes at most one live track per camera.
"""
from __future__ import annotations

import itertools
import time
from dataclasses import dataclass, field

import cv2
import numpy as np


class Floor:
    """Picture (fractions 0..1) -> shop floor (metres), from 4 calibration points."""

    def __init__(self, image_pts, world_pts):
        src = np.array(image_pts, np.float32).reshape(4, 2)
        dst = np.array(world_pts, np.float32).reshape(4, 2)
        self.H = cv2.getPerspectiveTransform(src, dst)

    @staticmethod
    def make(cfg):
        try:
            if cfg and len(cfg.get("image", [])) == 4 and len(cfg.get("world", [])) == 4:
                return Floor(cfg["image"], cfg["world"])
        except (cv2.error, ValueError, TypeError):
            pass
        return None

    def to_floor(self, x, y):
        p = self.H @ np.array([x, y, 1.0])
        return (float(p[0] / p[2]), float(p[1] / p[2])) if abs(p[2]) > 1e-9 else None


@dataclass
class Member:
    cam: str
    tid: int
    floor: tuple | None = None
    feat: dict | None = None
    seen: float = 0.0


@dataclass
class GlobalPerson:
    gid: int
    first: float
    last: float
    members: dict = field(default_factory=dict)          # cam -> Member (one live track per camera)
    feats: list = field(default_factory=list)            # recent appearance samples
    staff_votes: dict = field(default_factory=dict)      # cam -> zone role of that camera's track ("staff"/"customer"/None)
    face_id: str | None = None
    face_name: str | None = None

    def floor(self, now, max_age=1.5):
        pts = [m.floor for m in self.members.values() if m.floor is not None and now - m.seen <= max_age]
        return tuple(np.mean(np.array(pts), axis=0)) if pts else None

    @property
    def role(self):
        if self.face_id is not None or "staff" in self.staff_votes.values():
            return "staff"
        return "customer"

    @property
    def reason(self):
        if "staff" in self.staff_votes.values():
            return "zone"
        if self.face_id is not None:
            return "face"
        return "zone" if "customer" in self.staff_votes.values() else "default"


class Fusion:
    def __init__(self, link_m=1.0, appearance_match=0.72, appearance_confirm=0.45, margin=0.05, keep_s=10.0, similarity=None):
        self.link_m, self.app_match, self.app_confirm, self.margin, self.keep_s = link_m, appearance_match, appearance_confirm, margin, keep_s
        self.similarity = similarity                       # f(featA, featB) -> 0..1, or None (floor only)
        self.people: dict[int, GlobalPerson] = {}
        self.of: dict[tuple[str, int], int] = {}            # (cam, tid) -> gid
        self._ids = itertools.count(1)

    def _app(self, a, b):
        if self.similarity is None or a is None or not b:
            return None
        return max(self.similarity(a, f) for f in b[-6:])

    def update(self, cam, tid, now=None, floor=None, feat=None, zone_role=None):
        """A confirmed track of one camera in this picture. Returns its global person."""
        now = time.time() if now is None else now
        key = (cam, tid)
        gid = self.of.get(key)
        gp = self.people.get(gid) if gid is not None else None
        if gp is None:
            gp = self._link(cam, tid, now, floor, feat)
        m = gp.members.get(cam)
        if m is None or m.tid != tid:
            m = gp.members[cam] = Member(cam, tid)
        m.seen, gp.last = now, now
        if floor is not None:
            m.floor = floor
        if feat is not None:
            m.feat = feat
            gp.feats.append(feat)
            del gp.feats[:-12]
        if zone_role is not None:
            gp.staff_votes[cam] = zone_role
        return gp

    def appearance(self, cam, tid, feat, now=None):
        """Appearance features of a track arrived (computed in the background). A track that is still alone (only
        this camera, first seconds) may turn out to be a person another camera already follows: then it joins them."""
        now = time.time() if now is None else now
        gp = self.people.get(self.of.get((cam, tid), -1))
        if gp is None:
            return None
        m = gp.members.get(cam)
        if m is not None and m.tid == tid:
            m.feat = feat
        if len(gp.members) == 1 and now - gp.first < 15.0:
            other = self._best(cam, tid, now, m.floor if m else None, feat, exclude=gp.gid)
            if other is not None:
                self._move(cam, tid, gp, other)
                gp = other
        gp.feats.append(feat)
        del gp.feats[:-12]
        return gp

    def _move(self, cam, tid, src, dst):
        """Track (cam, tid) belonged to src (a person only this camera saw): it is dst."""
        dst.members[cam] = src.members.pop(cam)
        if cam in src.staff_votes:
            dst.staff_votes[cam] = src.staff_votes.pop(cam)
        if dst.face_id is None and src.face_id is not None:
            dst.face_id, dst.face_name = src.face_id, src.face_name
        dst.first, dst.last = min(dst.first, src.first), max(dst.last, src.last)
        self.of[(cam, tid)] = dst.gid
        if not src.members:
            self.people.pop(src.gid, None)

    def _link(self, cam, tid, now, floor, feat):
        best = self._best(cam, tid, now, floor, feat)
        if best is not None:
            self.of[(cam, tid)] = best.gid
            return best
        gp = GlobalPerson(next(self._ids), now, now)
        self.people[gp.gid] = gp
        self.of[(cam, tid)] = gp.gid
        return gp

    def _best(self, cam, tid, now, floor, feat, exclude=None):
        """The person (seen by other cameras just now) this track most likely is, or None."""
        best, best_s, second = None, -1.0, -1.0
        for gp in self.people.values():
            if gp.gid == exclude or now - gp.last > 2.0:
                continue
            live = gp.members.get(cam)
            if live is not None and live.tid != tid and now - live.seen < 1.0:
                continue                                      # already has a live track in this camera
            gf = gp.floor(now)
            app = self._app(feat, gp.feats)
            if floor is not None and gf is not None:
                d = float(np.hypot(floor[0] - gf[0], floor[1] - gf[1]))
                if d > self.link_m or (app is not None and app < self.app_confirm):
                    continue
                s = 1.0 - d / self.link_m + (app or 0.0)
            elif app is not None and app >= self.app_match:
                s = app
            elif live is not None and live.tid != tid:
                continue
            else:
                continue
            if s > best_s:
                best, best_s, second = gp, s, best_s
            elif s > second:
                second = s
        if best is not None and (floor is not None or best_s - second >= self.margin):
            return best
        return None

    def lost(self, cam, tid):
        """The camera dropped this track (person gone from that view)."""
        gid = self.of.pop((cam, tid), None)
        gp = self.people.get(gid) if gid is not None else None
        if gp and cam in gp.members and gp.members[cam].tid == tid:
            gp.members.pop(cam)
            gp.staff_votes.pop(cam, None)

    def gid_of(self, cam, tid):
        return self.of.get((cam, tid))

    def face(self, gid, staff_id, name):
        gp = self.people.get(gid)
        if gp is not None and staff_id:
            gp.face_id, gp.face_name = staff_id, name

    def sweep(self, now=None):
        """Forget people no camera has seen for keep_s."""
        now = time.time() if now is None else now
        for gid in [g for g, p in self.people.items() if now - p.last > self.keep_s and not p.members]:
            self.people.pop(gid)
        for gid in [g for g, p in self.people.items() if now - p.last > 3 * self.keep_s]:
            p = self.people.pop(gid)
            for m in p.members.values():
                self.of.pop((m.cam, m.tid), None)
