"""Joining one person's tracks from several cameras (no camera or model needed)."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jg.fusion import Floor, Fusion  # noqa: E402


def test_floor_calibration_maps_corners():
    f = Floor([[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 0], [4, 0], [4, 3], [0, 3]])
    x, y = f.to_floor(0.5, 0.5)
    assert abs(x - 2) < 1e-4 and abs(y - 1.5) < 1e-4


def test_same_floor_spot_two_cameras_is_one_person():
    fu = Fusion()
    a = fu.update("corner", 1, now=0.0, floor=(2.0, 1.0), zone_role="customer")
    b = fu.update("overhead", 7, now=0.1, floor=(2.3, 1.1))
    assert a.gid == b.gid and set(a.members) == {"corner", "overhead"}


def test_far_apart_are_two_people():
    fu = Fusion()
    a = fu.update("corner", 1, now=0.0, floor=(0.0, 0.0))
    b = fu.update("overhead", 2, now=0.1, floor=(3.0, 0.0))
    assert a.gid != b.gid


def test_staff_zone_on_any_camera_makes_the_person_staff():
    fu = Fusion()
    fu.update("overhead", 1, now=0.0, floor=(1.0, 1.0), zone_role="staff")
    g = fu.update("corner", 5, now=0.1, floor=(1.2, 1.0), zone_role=None)
    assert g.role == "staff" and g.reason == "zone"


def test_staff_face_from_face_camera_applies_everywhere():
    fu = Fusion()
    g = fu.update("face", 3, now=0.0, floor=(1.0, 2.0), zone_role="customer")
    fu.face(g.gid, "s1", "Asha")
    g2 = fu.update("overhead", 4, now=0.2, floor=(1.1, 2.1), zone_role="customer")
    assert g2.gid == g.gid and g2.role == "staff" and g2.face_name == "Asha"


def test_appearance_only_links_without_calibration():
    sim = lambda a, b: float(np.dot(a, b))   # noqa: E731
    fu = Fusion(similarity=sim)
    red, blue = np.array([1.0, 0, 0]), np.array([0, 1.0, 0])
    a = fu.update("cam1", 1, now=0.0, feat=red)
    b = fu.update("cam2", 9, now=0.5, feat=red * 0.99)
    c = fu.update("cam2", 10, now=0.5, feat=blue)
    assert a.gid == b.gid and c.gid != a.gid


def test_one_person_cannot_have_two_live_tracks_in_one_camera():
    fu = Fusion()
    a = fu.update("cam1", 1, now=0.0, floor=(1.0, 1.0))
    b = fu.update("cam1", 2, now=0.1, floor=(1.1, 1.0))     # someone right next to them in the same camera
    assert a.gid != b.gid


def test_track_lost_then_person_forgotten():
    fu = Fusion(keep_s=5)
    a = fu.update("cam1", 1, now=0.0, floor=(1.0, 1.0))
    fu.lost("cam1", 1)
    fu.sweep(now=10.0)
    assert a.gid not in fu.people


def test_appearance_arriving_later_joins_the_person_another_camera_follows():
    sim = lambda a, b: float(np.dot(a, b))   # noqa: E731
    fu = Fusion(similarity=sim)
    red = np.array([1.0, 0, 0])
    a = fu.update("cam1", 1, now=0.0)
    fu.appearance("cam1", 1, red, now=0.1)
    b = fu.update("cam2", 5, now=0.5)                  # new in cam2: no floor, no appearance yet -> its own person
    assert b.gid != a.gid
    g = fu.appearance("cam2", 5, red * 0.98, now=0.8)  # its appearance arrives: same as cam1's person
    assert g.gid == a.gid and set(g.members) == {"cam1", "cam2"} and b.gid not in fu.people
    assert fu.gid_of("cam2", 5) == a.gid
