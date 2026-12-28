#!/usr/bin/env python3
"""Red marks for a photo (development / tests): finds the most prominent person with the pose model and prints the
marks jg/evidence.py makes for them (their hands and their box) as JSON. With --out, also saves a marked copy.

    engine/.venv/Scripts/python engine/tools/mark_photo.py PHOTO.jpg [--out MARKED.jpg]
"""
import argparse
import json
import os
import sys
from pathlib import Path

os.environ.setdefault("YOLO_OFFLINE", "true")
os.environ.setdefault("YOLO_VERBOSE", "false")
ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))

import cv2  # noqa: E402

from jg.evidence import draw_marks, marks_for  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("photo")
    ap.add_argument("--out")
    a = ap.parse_args()
    from ultralytics import YOLO
    img = cv2.imread(a.photo)
    if img is None:
        sys.exit(f"cannot read {a.photo}")
    r = YOLO(str(ENGINE / "models" / "yolo11n-pose.pt"), task="pose").predict(img, imgsz=640, conf=0.3, classes=[0], verbose=False)[0]
    marks = []
    if r.boxes is not None and len(r.boxes):
        boxes = r.boxes.xyxy.cpu().numpy()
        i = int(((boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])).argmax())
        kps, kconf = r.keypoints.xy.cpu().numpy()[i], r.keypoints.conf.cpu().numpy()[i]
        marks = marks_for(boxes[i], kps, kconf, (img.shape[1], img.shape[0]))
    if a.out:
        cv2.imwrite(a.out, draw_marks(img, marks))
    print(json.dumps(marks))


if __name__ == "__main__":
    main()
