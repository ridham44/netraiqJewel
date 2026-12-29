"""Counting a tray on the counter: when it comes out, while it lies there, and when it goes back.

One TrayWatch per tray area (zone "tray_area" on the overhead camera), one tray at a time in it. The area is counted only
when it is still and no hand is over it, a few times (votes; the median counts). Then:
  pieces appear in an empty area           -> tray OUT, "out" count
  the area is still again, still pieces    -> "now" count
  the area is empty again                  -> tray BACK, "back" = the last still count
Result: returned | short | unsure. The zero-shot counter is not exact (see README), so a difference inside its known noise,
or a tray that was handled after its last count (nobody counted the final state), is "unsure": never "short", and
never "returned". M2 raises no alarms.
"""
from __future__ import annotations

import statistics
from dataclasses import dataclass, field

import numpy as np


@dataclass
class Period:
    """The area lying still, from `start` until something moves (`end`)."""
    pid: int
    start: float
    end: float | None = None
    votes: list = field(default_factory=list)

    @property
    def count(self):
        return round(statistics.median(self.votes)) if self.votes else None

    @property
    def spread(self):
        return max(self.votes) - min(self.votes) if self.votes else 0


@dataclass
class TrayRecord:
    id: str
    out_at: float
    count_out: int
    count_now: int
    out_period: int
    spread: int = 0
    last_end: float | None = None        # when the area last stopped being still with the tray in it
    back_at: float | None = None
    count_back: int | None = None
    status: str = "open"                 # open | returned | short | unsure


class TrayWatch:
    def __init__(self, key="tray", settle_s=1.5, votes=3, min_pieces=2, noise=0.1, blind_s=8.0, recount_s=60.0):
        self.key, self.settle_s, self.need, self.min_pieces, self.noise, self.blind_s = key, settle_s, votes, min_pieces, noise, blind_s
        self.recount_s = recount_s
        self.prev = self.ref = None
        self.still_since: float | None = None
        self.periods: dict[int, Period] = {}
        self.period: Period | None = None
        self.n, self.applied = 0, 0
        self.pending = False
        self.record: TrayRecord | None = None
        self.last: TrayRecord | None = None

    # ------------------------------------------------------------------ is it time to count?
    @staticmethod
    def _diff(a, b, pixel=18):
        return float((np.abs(a.astype(np.int16) - b.astype(np.int16)) > pixel).mean())

    def look(self, small, hands: bool, now: float) -> int | None:
        """small: small grey picture of the area. Returns a period id when a count of this very picture is wanted."""
        moved = self.prev is None or self._diff(small, self.prev) >= 0.01
        self.prev = small
        if moved or hands:
            self.still_since = None
            if self.period is not None:
                self.period.end = now
                if self.record is not None and self.period.pid == self.applied:         # only a COUNTED state is a known state
                    self.record.last_end = now
                self.period = None
            return None
        if self.still_since is None:
            self.still_since = now
        if now - self.still_since < self.settle_s:
            return None
        if self.period is None:
            self.n += 1
            self.period = self.periods[self.n] = Period(self.n, self.still_since)
            self.ref = small
            for old in [k for k in self.periods if k < self.n - 3]:
                del self.periods[old]
        elif len(self.period.votes) >= self.need and self._diff(small, self.ref) >= 0.03:   # crept away slowly: a new look
            self.period.end, self.period = now, None
            return None
        if self.pending or len(self.period.votes) >= self.need:
            return None
        self.pending = True
        return self.period.pid

    # ------------------------------------------------------------------ a count came back
    def counted(self, pid: int, pieces: int, tray_seen: bool, now: float) -> str | None:
        """Returns what changed: 'out' | 'now' | 'back' | None."""
        self.pending = False
        p = self.periods.get(pid)
        if p is None or pid < self.applied:
            return None
        p.votes.append(int(pieces))
        n, r = p.count, self.record
        full = n >= self.min_pieces or (tray_seen and n > 0)
        if r is None:
            if full:
                self.applied = pid
                self.record = TrayRecord(f"{self.key}-{int(p.start * 1000)}", p.start, n, n, pid, p.spread, p.end)
                return "out"
            return None
        if full:
            self.applied = pid
            before = (r.count_out, r.count_now)
            if pid == r.out_period:
                r.count_out = n
            r.count_now, r.spread, r.last_end = n, max(r.spread, p.spread), p.end
            return "now" if (r.count_out, r.count_now) != before else None
        if len(p.votes) < min(2, self.need):              # one empty count is not enough to say the tray is gone
            return None
        # still moments between the last count and the empty area that nobody counted: the tray may have changed there
        unseen = any(self.applied < q < pid and not x.votes for q, x in self.periods.items()) or pid - self.applied > 3
        self.applied = pid
        r.back_at, r.count_back = p.start, r.count_now
        r.status = "unsure" if unseen else self._judge(r, p)
        self.last, self.record = r, None
        return "back"

    def _judge(self, r, empty):
        lost = r.count_out - r.count_back
        slack = max(1, r.spread, round(self.noise * r.count_out))
        if lost == 0:
            return "returned"
        if r.last_end is None or empty.start - r.last_end > self.blind_s or abs(lost) <= slack or lost < 0:
            return "unsure"
        return "short"

    @property
    def state(self):
        if self.period is None:
            return "moving"
        if len(self.period.votes) < self.need:
            return "counting"
        return "tray" if self.record else "empty"

    def view(self):
        f = lambda r: r and {"id": r.id, "out_at": r.out_at, "count_out": r.count_out, "count_now": r.count_now, "back_at": r.back_at,  # noqa: E731
                             "count_back": r.count_back, "status": r.status}
        return {"state": self.state, "tray": f(self.record), "last": f(self.last)}
