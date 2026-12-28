#!/usr/bin/env python3
"""How many camera pictures a second this PC can analyse with the person model: graphics chip vs processor, one
picture at a time vs batches. Use it to size the client PC (how many cameras, at what rate).

    engine/.venv/Scripts/python engine/tools/bench.py [--video FILE] [--seconds 15]

Exports models/yolo11n-pose_b<N>_openvino_model (fixed batch N) once if missing.
"""
import argparse
import os
import sys
import time
from pathlib import Path

os.environ.setdefault("YOLO_OFFLINE", "true")
os.environ.setdefault("YOLO_VERBOSE", "false")
import cv2  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "engine" / "models"
sys.path.insert(0, str(ROOT / "engine"))


def frames(video, n=32, size=(960, 540)):
    cap, out = cv2.VideoCapture(str(video)), []
    while len(out) < n:
        ok, f = cap.read()
        if not ok:
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            continue
        out.append(cv2.resize(f, size))
    return out


def export(batch):
    """Fixed-batch copy, exported from a renamed copy of the .pt so the normal model folder is never touched."""
    import shutil
    from ultralytics import YOLO
    stem = f"yolo11n-pose_b{batch}"
    dest = MODELS / f"{stem}_openvino_model"
    if (dest / f"{stem}.xml").exists():
        return dest
    pt = MODELS / f"{stem}.pt"
    shutil.copy(MODELS / "yolo11n-pose.pt", pt)
    YOLO(str(pt)).export(format="openvino", imgsz=640, batch=batch, half=False)
    pt.unlink()
    return dest


def run(model_path, device, batch, pics, seconds):
    from ultralytics import YOLO
    m = YOLO(str(model_path), task="pose")
    kw = dict(imgsz=640, conf=0.3, classes=[0], verbose=False, device=device)
    m.predict(pics[:batch], **kw)                                     # warm-up (and compile)
    n, t0, i = 0, time.perf_counter(), 0
    while time.perf_counter() - t0 < seconds:
        m.predict(pics[i:i + batch] if batch > 1 else pics[i], **kw)
        n += batch
        i = (i + batch) % (len(pics) - batch)
    el = time.perf_counter() - t0
    return n / el, 1000 * el / (n / batch)


def main():
    from jg.people import enable_openvino_cache
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", default=str(ROOT / "datasets/kaggle-shoplifting-kipshidze/shoplifting/shoplifting-15.mp4"))
    ap.add_argument("--seconds", type=float, default=12)
    a = ap.parse_args()
    enable_openvino_cache(ROOT / "engine" / "_openvino_cache")
    pics = frames(a.video)
    print(f"{'where':<28}{'batch':>6}{'pictures/s':>12}{'ms/call':>10}")
    for dev, label in (("xpu:0", "Intel graphics (OpenVINO)"), ("cpu", "processor (OpenVINO)")):
        for b in (1, 4, 8):
            path = MODELS / "yolo11n-pose_openvino_model" if b == 1 else export(b)
            try:
                ps, ms = run(path, dev, b, pics, a.seconds)
                print(f"{label:<28}{b:>6}{ps:>12.1f}{ms:>10.0f}", flush=True)
            except Exception as e:  # noqa: BLE001
                print(f"{label:<28}{b:>6}  failed: {str(e)[:80]}", flush=True)


if __name__ == "__main__":
    main()
