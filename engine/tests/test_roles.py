"""Staff / customer decisions (no camera or model needed):  engine/.venv/Scripts/python -m pytest engine/tests"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jg import zones as Z  # noqa: E402
from jg.roles import CUSTOMER, STAFF, RoleJudge  # noqa: E402

# overhead view: staff side is the top half, customer side the bottom half (the counter in between)
ZONES = {"staff": [[0, 0], [1, 0], [1, 0.45], [0, 0.45]], "customer": [[0, 0.55], [1, 0.55], [1, 1], [0, 1]]}
W, H = 1000, 1000


def box_at(cx, cy, s=100):
    return (cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2)


def test_inside_polygon():
    sq = [(0, 0), (1, 0), (1, 1), (0, 1)]
    assert Z.inside(sq, 0.5, 0.5)
    assert not Z.inside(sq, 1.5, 0.5)
    tri = [(0, 0), (1, 0), (0, 1)]
    assert Z.inside(tri, 0.2, 0.2) and not Z.inside(tri, 0.8, 0.8)


def test_clean_drops_bad_polygons():
    z = Z.clean({"staff": [[0, 0], [1, 0]], "customer": [[0, 0], [2, 0], [1, 1]], "x": "bad"})
    assert "staff" not in z and "x" not in z
    assert z["customer"][0][1] == (1.0, 0.0)


def test_zones_of_two_counters_on_one_camera():
    merged, own = Z.by_counter({"c1": {"staff": [[0, 0], [0.4, 0], [0.4, 0.4]]}, "c2": {"staff": [[0.6, 0], [1, 0], [1, 0.4]]}})
    assert len(merged["staff"]) == 2 and set(own) == {"c1", "c2"}
    assert Z.zone_at(merged, 0.3, 0.1) == "staff" and Z.zone_at(merged, 0.9, 0.1) == "staff" and Z.zone_at(merged, 0.5, 0.1) is None


def test_default_is_customer():
    j = RoleJudge({})
    assert j.update(1, box_at(500, 200), W, H).role == CUSTOMER


def test_staff_zone_makes_staff():
    j = RoleJudge(ZONES, zone_votes=5)
    for _ in range(5):
        s = j.update(1, box_at(500, 200), W, H)
    assert s.role == STAFF and s.reason == "zone"


def test_customer_leaning_over_briefly_stays_customer():
    j = RoleJudge(ZONES, zone_votes=9, zone_majority=0.6)
    for _ in range(9):
        j.update(2, box_at(500, 800), W, H)
    for _ in range(3):                       # body centre over the staff side for 3 pictures
        s = j.update(2, box_at(500, 300), W, H)
    assert s.role == CUSTOMER


def test_staff_face_overrides_customer_zone_and_sticks():
    j = RoleJudge(ZONES, zone_votes=5, name_votes=2)
    for _ in range(5):
        j.update(3, box_at(500, 800), W, H)
    j.face_result(3, {"staff_id": "s1", "name": "Asha"})
    assert j.st[3].role == CUSTOMER          # one face is not enough
    j.face_result(3, {"staff_id": "s1", "name": "Asha"})
    s = j.update(3, box_at(500, 800), W, H)
    assert s.role == STAFF and s.reason == "face" and s.face_name == "Asha"
    assert not j.wants_face(3)


def test_unknown_face_keeps_customer():
    j = RoleJudge(ZONES, zone_votes=5)
    j.update(4, box_at(500, 800), W, H)
    j.face_result(4, {"staff_id": None})
    assert j.st[4].role == CUSTOMER and j.wants_face(4)
