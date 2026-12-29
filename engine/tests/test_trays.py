import numpy as np
import pytest

from jg.trays import TrayWatch


def pic(v):
    return np.full((20, 30), v, np.uint8)


class Desk:
    """Plays a tray area: still(value, seconds, pieces) and hands(seconds)."""

    def __init__(self, **k):
        self.w, self.t, self.log = TrayWatch("c1-0", **k), 1000.0, []

    def still(self, v, secs, pieces, tray=True):
        ps = iter(pieces if isinstance(pieces, list) else [])
        for _ in range(int(secs * 3)):
            self.t += 1 / 3
            pid = self.w.look(pic(v), False, self.t)
            if pid is not None:
                n = next(ps, pieces[-1]) if isinstance(pieces, list) else pieces
                c = self.w.counted(pid, n, tray and n > 0, self.t)
                if c:
                    self.log.append(c)

    def hands(self, secs):
        for i in range(int(secs * 3)):
            self.t += 1 / 3
            self.w.look(pic(100 + 40 * (i % 2)), True, self.t)


def test_full_tray_returns():
    d = Desk()
    d.still(10, 5, 0)
    assert d.w.record is None and d.w.state == "empty"
    d.hands(2); d.still(200, 5, 12)
    assert d.w.record.count_out == 12 and d.w.state == "tray"
    d.hands(3); d.still(10, 5, 0)
    assert d.w.last.status == "returned" and d.w.last.count_back == 12 and d.w.record is None
    assert d.log == ["out", "back"]


def test_two_missing_is_short_one_is_unsure():
    for left, want in ((10, "short"), (11, "unsure"), (13, "unsure")):
        d = Desk()
        d.hands(1); d.still(200, 5, 12); d.hands(3); d.still(190, 5, left); d.hands(2); d.still(10, 5, 0)
        assert d.w.last.status == want, left
        assert (d.w.last.count_out, d.w.last.count_back) == (12, left)


def test_full_tray_noise_is_never_short():
    d = Desk()
    d.hands(1); d.still(200, 5, [60, 66, 62]); d.hands(3); d.still(190, 5, 57); d.hands(2); d.still(10, 5, 0)
    assert d.w.last.count_out == 62 and d.w.last.status == "unsure"


def test_tray_lifted_after_long_handling_is_unsure():
    d = Desk()
    d.hands(1); d.still(200, 5, 12); d.hands(3); d.still(190, 5, 8); d.hands(20); d.still(10, 5, 0)
    assert d.w.last.status == "unsure"


def test_tray_changed_after_its_last_count_is_unsure():
    """Seen in a test run: 3 rings taken, the slow counter missed that moment, and the tray was called returned."""
    d = Desk()
    d.hands(1); d.still(200, 5, 12); d.hands(2)
    d.w.pending = True; d.still(190, 5, 9); d.w.pending = False       # lies still again, but the counter is busy
    d.hands(2); d.still(10, 5, 0)
    assert d.w.last.status == "unsure"


def test_never_counts_with_hands_or_movement():
    w = TrayWatch()
    for i in range(30):
        assert w.look(pic(10), True, i / 3) is None
    for i in range(30):
        assert w.look(pic(10 + 60 * (i % 2)), False, 10 + i / 3) is None


def test_single_empty_count_does_not_close():
    d = Desk()
    d.hands(1); d.still(200, 5, 12); d.hands(1); d.still(190, 5, [0, 12, 12])
    assert d.w.record is not None and d.w.last is None


def test_late_count_of_an_ended_period_still_counts():
    w = TrayWatch()
    pid = None
    t = 0.0
    while pid is None:
        t += 1 / 3
        pid = w.look(pic(200), False, t)
    w.look(pic(90), True, t + 1)                 # hands arrive while the slow counter is still busy
    assert w.counted(pid, 9, True, t + 3) == "out" and w.record.last_end == pytest.approx(t + 1)
