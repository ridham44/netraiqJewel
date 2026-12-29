"""Hands on the overhead picture: MediaPipe Hand Landmarker (Google, Apache-2.0), 21 points per hand, processor."""
from __future__ import annotations

import time
from pathlib import Path

import cv2
import numpy as np

WRIST = 0
# base knuckle -> middle joint of each finger: where a ring is worn
RING_SEGMENTS = [(2, 3), (5, 6), (9, 10), (13, 14), (17, 18)]


class Hands:
    def __init__(self, path: Path, conf=0.4, most=4):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision
        self.mp = mp
        self.lm = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
            base_options=BaseOptions(model_asset_buffer=Path(path).read_bytes()), num_hands=most,       # (buffer: paths with non-English letters fail)
            min_hand_detection_confidence=conf, min_hand_presence_confidence=conf))
        self.ms = 0.0

    def detect(self, img) -> list[np.ndarray]:
        """21 x 2 points (pixels of the picture given) per hand."""
        t = time.perf_counter()
        h, w = img.shape[:2]
        r = self.lm.detect(self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=cv2.cvtColor(img, cv2.COLOR_BGR2RGB)))
        self.ms = 0.8 * self.ms + 0.2 * (time.perf_counter() - t) * 1000
        return [np.array([[p.x * w, p.y * h] for p in hand], np.float32) for hand in r.hand_landmarks]


def hand_size(pts) -> float:
    return float(np.linalg.norm(pts[9] - pts[WRIST])) or 1.0             # wrist to middle knuckle


def on_hand(kind, box, pts) -> str | None:
    """'worn' (a ring round a finger, a bracelet at the wrist), 'hand' (held), or None (not at this hand)."""
    c = np.array([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2], np.float32)
    s = hand_size(pts)
    if kind == "bracelet" and np.linalg.norm(c - pts[WRIST]) < 0.6 * s:
        return "worn"
    if kind == "ring":
        for a, b in RING_SEGMENTS:
            d, n = pts[b] - pts[a], float(np.dot(pts[b] - pts[a], pts[b] - pts[a])) or 1.0
            k = float(np.dot(c - pts[a], d)) / n
            if 0.1 <= k <= 0.95 and np.linalg.norm(c - (pts[a] + k * d)) < 0.12 * s:
                return "worn"
    m = 0.15 * s
    lo, hi = pts.min(0) - m, pts.max(0) + m
    return "hand" if bool((c >= lo).all() and (c <= hi).all()) else None
