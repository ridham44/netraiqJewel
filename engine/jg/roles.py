"""Staff or customer, per tracked person (design section 4, step 2).

Order of strength, as in the design:
  1. zone: the person's place is in the "staff" zone (behind the counter)        -> staff
  2. face: their face matches an enrolled staff member (name_votes agreeing faces) -> staff, for the rest of the track
  3. uniform classifier (later, optional)
  Otherwise: customer. "A person is customer unless the zone or face says staff."

The zone decision uses the majority of the last `zone_votes` frames, so a customer leaning over the counter for a
moment does not become staff. A person who leaves the staff zone is judged again by where they are now (a staff
member walking round to the front is a customer until their face is recognised): this can only cause extra
warnings, never hide a customer.
"""
from __future__ import annotations

from collections import Counter, deque

from . import zones as Z

STAFF, CUSTOMER = "staff", "customer"


class RoleState:
    __slots__ = ("votes", "zone_role", "face_name", "face_id", "face_hits", "nobody_hits", "role", "reason")

    def __init__(self, n):
        self.votes: deque = deque(maxlen=n)
        self.zone_role: str | None = None
        self.face_name: str | None = None
        self.face_id: str | None = None
        self.face_hits: Counter = Counter()          # staff id -> agreeing good faces
        self.nobody_hits = 0                         # good faces that matched no staff member
        self.role, self.reason = CUSTOMER, "default"


class RoleJudge:
    def __init__(self, zones: dict, zone_votes=9, zone_majority=0.6, name_votes=2, anchor="center"):
        self.zones = Z.clean(zones)
        self.n, self.majority, self.name_votes = int(zone_votes), float(zone_majority), int(name_votes)
        self.anchor = anchor                         # overhead: body centre; side camera: feet ("bottom")
        self.st: dict[int, RoleState] = {}

    def anchor_point(self, box, w, h):
        x1, y1, x2, y2 = box
        y = y2 if self.anchor == "bottom" else (y1 + y2) / 2
        return ((x1 + x2) / 2) / w, y / h

    def update(self, tid: int, box, w: int, h: int) -> RoleState:
        s = self.st.get(tid)
        if s is None:
            s = self.st[tid] = RoleState(self.n)
        x, y = self.anchor_point(box, w, h)
        s.votes.append(Z.zone_at(self.zones, x, y))
        known = [v for v in s.votes if v is not None]
        if known:
            top, k = Counter(known).most_common(1)[0]
            if k >= self.majority * len(s.votes):
                s.zone_role = STAFF if top == "staff" else CUSTOMER
        self._decide(s)
        return s

    def face_result(self, tid: int, res: dict):
        """A background face check finished for this person (see staffdb.FaceChecker)."""
        s = self.st.get(tid)
        if s is None:
            return
        sid = res.get("staff_id")
        if sid:
            s.face_hits[sid] += 1
            if s.face_hits[sid] >= self.name_votes:
                s.face_id, s.face_name = sid, res.get("name")
        else:
            s.nobody_hits += 1
        self._decide(s)

    def wants_face(self, tid: int) -> bool:
        """Still worth a face check: no staff name yet, and not already clearly a stranger many times over."""
        s = self.st.get(tid)
        return s is not None and s.face_id is None and s.nobody_hits < 12

    def forget(self, tid: int):
        self.st.pop(tid, None)

    def staff_changed(self):
        """The enrolled staff changed: strangers get checked again."""
        for s in self.st.values():
            s.nobody_hits = 0

    @staticmethod
    def _decide(s: RoleState):
        if s.zone_role == STAFF:
            s.role, s.reason = STAFF, "zone"
        elif s.face_id is not None:
            s.role, s.reason = STAFF, "face"
        else:
            s.role, s.reason = CUSTOMER, ("zone" if s.zone_role == CUSTOMER else "default")
