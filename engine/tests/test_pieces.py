import numpy as np

from jg.detectors.base import Found
from jg.detectors.owl import count_pieces
from jg.hands import on_hand
from jg.pieces import PieceTracker, merge_found


def hand():
    """An upright open hand: wrist at (100, 200), middle knuckle at (100, 100), fingers going up."""
    p = np.zeros((21, 2), np.float32)
    p[0] = (100, 200)
    for f, x in enumerate((50, 75, 100, 125, 150)):
        for j in range(4):
            p[1 + 4 * f + j] = (x, 100 - 25 * j)
    return p


def box(x, y, r=6):
    return (x - r, y - r, x + r, y + r)


def test_ring_worn_held_or_elsewhere():
    assert on_hand("ring", box(100, 88), hand()) == "worn"          # on the middle finger, above the knuckle
    assert on_hand("ring", box(88, 30), hand()) == "hand"           # between the finger tips
    assert on_hand("ring", box(400, 400), hand()) is None
    assert on_hand("bracelet", box(100, 215, 30), hand()) == "worn"


def test_tracker_keeps_id_confirms_and_forgets():
    t = PieceTracker(confirm=3, forget_s=3)
    for i in range(3):
        x = 0.5 + 0.01 * i
        t.update([("ring" if i else "earring", 0.4, (x, 0.5, x + 0.02, 0.52), "hand", 2, "customer")], 10 + i / 3)
        assert len(t.shown(10 + i / 3)) == (1 if i == 2 else 0)
    p = t.shown(10.7)[0]
    assert (p.pid, p.kind, p.place, p.holder) == (1, "ring", "hand", 2)
    t.update([("ring", 0.4, (0.1, 0.1, 0.12, 0.12), "tray", None, None)], 11)
    assert t.n == 2
    t.update([], 20)
    assert not t.tracks


def test_holder_always_fits_the_place():
    t, b = PieceTracker(confirm=1), (0.5, 0.5, 0.52, 0.52)
    for i, (place, who) in enumerate([("hand", 1), ("hand", 1), ("counter", None)]):
        p = t.update([("ring", 0.4, b, place, who, who and "customer")], 10 + i / 3)[0]
    assert (p.place, p.holder) == ("hand", 1)
    for i in range(4):
        p = t.update([("ring", 0.4, b, "counter", None, None)], 11 + i / 3)[0]
    assert (p.place, p.holder, p.holder_role) == ("counter", None, None)


def test_same_piece_from_two_crops_counts_once():
    assert len(merge_found([("ring", 0.3, (10, 10, 20, 20)), ("ring", 0.5, (11, 9, 21, 19)), ("ring", 0.2, (50, 50, 60, 60))])) == 2


def test_count_ignores_trays_rows_and_wrappers():
    f = [Found("ring", 0.5, (i * 20, 10, i * 20 + 15, 25)) for i in range(5)]
    f += [Found("tray", 0.5, (0, 0, 200, 100)), Found("necklace", 0.3, (0, 0, 190, 90)), Found("ring", 0.3, (0, 8, 56, 27))]
    assert len(count_pieces(f, (100, 200, 3))) == 5
