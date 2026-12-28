"""Evidence marks (no model needed)."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from jg.evidence import draw_marks, marks_for  # noqa: E402


def test_hands_mark_covers_both_wrists():
    kps = np.zeros((17, 2), np.float32)
    kconf = np.zeros(17, np.float32)
    kps[9], kps[10] = (300, 400), (340, 410)
    kconf[9] = kconf[10] = 0.9
    m = marks_for((250, 100, 400, 700), kps, kconf, size=(1000, 800))
    hands = next(x for x in m if x["kind"] == "hands")["box"]
    assert hands[0] < 0.30 < hands[2] and hands[0] < 0.34 < hands[2]
    assert hands[1] < 0.5 < hands[3]
    assert any(x["kind"] == "person" for x in m)


def test_no_hands_mark_when_wrists_unseen():
    m = marks_for((10, 10, 50, 90), np.zeros((17, 2)), np.zeros(17), size=(100, 100))
    assert [x["kind"] for x in m] == ["person"]


def test_draw_marks_keeps_original():
    img = np.zeros((100, 100, 3), np.uint8)
    out = draw_marks(img, [{"kind": "hands", "box": [0.2, 0.2, 0.6, 0.6]}])
    assert img.sum() == 0 and out[..., 2].sum() > 0
