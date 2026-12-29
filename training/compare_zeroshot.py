"""Which zero-shot detector finds jewellery? Same frames, text prompts, boxes drawn on contact sheets + timings.
    training/.venv/Scripts/python training/compare_zeroshot.py frames | yolo | owl
Results: training/out/<model>.jpg and the numbers printed."""
import sys
import time
from pathlib import Path

import cv2
import numpy as np

if sys.platform == "win32":
    import ctypes
    ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)      # no standby while measuring
T = Path(__file__).resolve().parent
OUT, FR = T / "out", T / "out" / "frames"
STOCK = T.parent / "datasets" / "stock-jewellery"
WANT = [("coverr-rings-on-display", 0.5), ("coverr-woman-tries-ring-stall", 0.2), ("coverr-woman-tries-ring-stall", 0.6),
        ("pexels-36353836-gold-jewelry-store", 0.5), ("pexels-7166882-couple-choosing-ring", 0.5), ("pexels-8855209-woman-gold-necklaces", 0.4)]
PROMPTS = ["ring", "bracelet", "necklace", "earring", "jewelry tray"]
COL = [(60, 60, 255), (0, 200, 255), (0, 220, 0), (255, 0, 255), (255, 160, 0)]


def frames():
    FR.mkdir(parents=True, exist_ok=True)
    for i, (n, p) in enumerate(WANT):
        c = cv2.VideoCapture(str(STOCK / f"{n}.mp4"))
        c.set(1, int(c.get(7) * p))
        ok, f = c.read()
        assert ok, n
        k = 1280 / max(f.shape[:2])
        cv2.imwrite(str(FR / f"{i}.jpg"), cv2.resize(f, None, fx=k, fy=k, interpolation=cv2.INTER_AREA))


def sheet(name, dets, ms):
    tiles, counts = [], []
    for i, d in enumerate(dets):
        im = cv2.imread(str(FR / f"{i}.jpg"))
        for c, s, (x1, y1, x2, y2) in d:
            cv2.rectangle(im, (int(x1), int(y1)), (int(x2), int(y2)), COL[c], 2)
            cv2.putText(im, f"{PROMPTS[c][:5]} {s:.2f}", (int(x1), int(y1) - 3), 0, 0.5, COL[c], 1, cv2.LINE_AA)
        k = min(640 / im.shape[1], 420 / im.shape[0])
        im = cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
        t = np.zeros((420, 640, 3), np.uint8)
        t[:im.shape[0], :im.shape[1]] = im
        tiles.append(t)
        counts.append({PROMPTS[c]: sum(1 for x in d if x[0] == c) for c in range(len(PROMPTS)) if any(x[0] == c for x in d)})
    cv2.imwrite(str(OUT / f"{name}.jpg"), np.vstack([np.hstack(tiles[:3]), np.hstack(tiles[3:])]))
    print(f"{name:26s} {ms:6.0f} ms/picture", counts, flush=True)


def yolo(which=("yolov8s-worldv2", "yolov8l-worldv2", "yoloe-11s-seg", "yoloe-11l-seg")):
    from ultralytics import YOLOE, YOLOWorld
    ims = [cv2.imread(str(FR / f"{i}.jpg")) for i in range(len(WANT))]
    for w, sz, conf in (("yolov8s-worldv2", 1280, 0.05), ("yolov8l-worldv2", 1280, 0.05), ("yoloe-11s-seg", 1280, 0.1), ("yoloe-11l-seg", 1280, 0.1)):
        if w not in which:
            continue
        m = (YOLOE if "yoloe" in w else YOLOWorld)(str(T / "weights" / f"{w}.pt"))
        m.set_classes(PROMPTS)
        m.predict(ims[0], imgsz=sz, verbose=False, device="cpu")
        t = time.perf_counter()
        rs = [m.predict(im, imgsz=sz, conf=conf, iou=0.5, verbose=False, device="cpu", max_det=300)[0] for im in ims]
        ms = (time.perf_counter() - t) * 1000 / len(ims)
        sheet(w, [[(int(c), float(s), b.tolist()) for c, s, b in zip(r.boxes.cls, r.boxes.conf, r.boxes.xyxy)] for r in rs], ms)


def owl():
    import torch
    from transformers import Owlv2ForObjectDetection, Owlv2Processor
    mid = "google/owlv2-base-patch16-ensemble"
    pr, m = Owlv2Processor.from_pretrained(mid), Owlv2ForObjectDetection.from_pretrained(mid).eval()
    dets, t = [], time.perf_counter()
    for i in range(len(WANT)):
        im = cv2.cvtColor(cv2.imread(str(FR / f"{i}.jpg")), cv2.COLOR_BGR2RGB)
        inp = pr(text=[[f"a photo of a {p}" for p in PROMPTS]], images=im, return_tensors="pt")
        with torch.no_grad():
            o = m(**inp)
        s, c = o.logits[0].sigmoid().max(-1)
        b = o.pred_boxes[0].numpy() * max(im.shape[:2])            # the picture is padded to a square
        k = s.numpy() > 0.15
        xy = np.stack([b[:, 0] - b[:, 2] / 2, b[:, 1] - b[:, 3] / 2, b[:, 2], b[:, 3]], 1)[k]
        s, c = s.numpy()[k], c.numpy()[k]
        keep = cv2.dnn.NMSBoxes(xy.tolist(), s.tolist(), 0.15, 0.5) if len(s) else []
        dets.append([(int(c[j]), float(s[j]), [xy[j][0], xy[j][1], xy[j][0] + xy[j][2], xy[j][1] + xy[j][3]]) for j in np.array(keep).flatten()])
    sheet("owlv2-base", dets, (time.perf_counter() - t) * 1000 / len(WANT))


{"frames": frames, "yolo": lambda: yolo(*([sys.argv[2:]] if sys.argv[2:] else [])), "owl": owl}[sys.argv[1]]()
