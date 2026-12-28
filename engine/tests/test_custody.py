"""Custody rules with shop tags (no camera or model needed)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jg.custody import HAND, OWN, SHOP, TRAY, WORN, CustodyBook  # noqa: E402


def seen(book, pid, t, place, tag, who=None, role=None, n=5, kind="ring"):
    ev = []
    for i in range(n):
        ev += book.observe(pid, t + i * 0.2, place, tag_seen=tag, holder=who, holder_role=role, kind=kind)
    return ev


def test_own_ring_off_try_shop_ring_put_back_own_on_no_alarm():
    """The client's case: own ring off, shop ring tried and put back, own ring on again -> no alarm."""
    b = CustodyBook()
    seen(b, "own1", 0, WORN, False, "c1", "customer")            # customer wearing their own ring (no tag)
    assert b.owner_of("own1") == OWN
    b.tray_out("T1", 5, total=8, tagged=8)
    ev = seen(b, "own1", 6, HAND, False, "c1", "customer")       # takes it off
    ev += seen(b, "r7", 8, TRAY, True)                           # shop ring on the tray (tag seen)
    ev += seen(b, "r7", 10, WORN, True, "c1", "customer")        # tries the shop ring on
    ev += seen(b, "r7", 20, TRAY, True)                          # puts it back on the tray
    ev += seen(b, "own1", 22, WORN, False, "c1", "customer")     # own ring back on
    ev += b.tray_back("T1", 30, total=8, tagged=8)
    ev += b.person_left("c1", "customer", 40)
    assert ev == []


def test_own_ring_put_in_tray_shop_ring_kept_is_a_swap_alarm():
    b = CustodyBook()
    seen(b, "own1", 0, WORN, False, "c1", "customer")
    b.tray_out("T1", 5, total=8, tagged=8)
    seen(b, "r7", 8, TRAY, True)
    seen(b, "r7", 10, WORN, True, "c1", "customer")
    seen(b, "own1", 20, TRAY, False)                             # own (untagged) ring goes into the tray instead
    ev = b.tray_back("T1", 30, total=8, tagged=7)                # same count, one tag fewer
    assert [e["rule"] for e in ev] == ["tray_swap"]
    ev = b.person_left("c1", "customer", 40)                     # and leaves wearing the shop ring
    assert [e["rule"] for e in ev] == ["left_with_customer"]


def test_tray_short_alarm():
    b = CustodyBook()
    b.tray_out("T2", 0, total=6, tagged=6)
    assert [e["rule"] for e in b.tray_back("T2", 60, total=5, tagged=5)] == ["tray_short"]


def test_shop_piece_billed_no_alarm():
    b = CustodyBook()
    b.tray_out("T3", 0, total=4, tagged=4)
    seen(b, "b1", 1, TRAY, True, kind="bangle")
    seen(b, "b1", 3, HAND, True, "c2", "customer", kind="bangle")
    b.bill(50)
    assert b.person_left("c2", "customer", 60) == []


def test_tag_removed_warning_once():
    b = CustodyBook()
    seen(b, "e1", 0, TRAY, True, kind="earring")
    ev = seen(b, "e1", 2, HAND, True, "c3", "customer", kind="earring")
    ev += seen(b, "e1", 4, HAND, False, "c3", "customer", n=8, kind="earring")
    assert [e["rule"] for e in ev] == ["tag_removed"]


def test_staff_never_alarms():
    b = CustodyBook()
    seen(b, "r1", 0, TRAY, True)
    seen(b, "r1", 2, HAND, True, "s1", "staff")
    assert b.person_left("s1", "staff", 10) == []


def test_untagged_piece_from_tray_is_still_shop():
    """A shop piece whose tag is hidden is the shop's because it came out of the tray."""
    b = CustodyBook()
    seen(b, "c9", 0, TRAY, None, kind="chain")
    assert b.owner_of("c9") == SHOP
    seen(b, "c9", 2, WORN, False, "c4", "customer", kind="chain")
    assert [e["rule"] for e in b.person_left("c4", "customer", 9)] == ["left_with_customer"]


def test_worn_untagged_after_touching_shop_pieces_is_not_trusted_as_own():
    """A customer who already handled shop pieces cannot make a piece 'their own' just by wearing it untagged."""
    b = CustodyBook()
    seen(b, "r2", 0, TRAY, True)
    seen(b, "r2", 1, HAND, True, "c5", "customer")
    seen(b, "x1", 5, WORN, False, "c5", "customer")
    assert b.owner_of("x1") != OWN
