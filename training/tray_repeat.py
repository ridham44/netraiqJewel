"""How far can a zero-shot tray count be trusted? Same tray with small light/position/noise changes, then rings removed."""
import ctypes, sys
from pathlib import Path
import cv2, numpy as np
T = Path(__file__).resolve().parent
sys.path.insert(0, str(T.parent / "engine"))
from jg.detectors import make
from jg.detectors.owl import count_pieces
ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
det = make({"type": "owlv2", "path": "zeroshot/owlv2-jewel", "conf": 0.1}, T.parent / "engine/models")
full = cv2.imread(str(T / "out/frames/0.jpg")); rng = np.random.default_rng(1)
# the front tray: a full one, and a crop with ~12 big rings (what a close overhead camera sees of a small tray)
for name, im in (("full tray", full[230:720, 0:1130]), ("part of a tray (~12 rings)", full[440:660, 0:560])):
    def cnt(x):
        f = det.detect(x)
        return {c: count_pieces([p for p in f if p.conf >= c], x.shape) for c in (0.12, 0.16, 0.2, 0.25, 0.3)}
    res = []
    for k in range(6):
        dx, dy, g = (0, 0, 1.0) if k == 0 else (rng.integers(-6, 7), rng.integers(-6, 7), rng.uniform(0.88, 1.12))
        v = cv2.warpAffine(im, np.float32([[1, 0, dx], [0, 1, dy]]), im.shape[1::-1], borderMode=cv2.BORDER_REPLICATE)
        v = np.clip(v * g + rng.normal(0, 4 if k else 0, v.shape), 0, 255).astype(np.uint8)
        res.append(cnt(v))
    base = res[0]
    for c in base:
        print(f"{name} conf {c}: same tray counted", [len(r[c]) for r in res], flush=True)
    big = sorted([p for p in base[0.2] if p.kind == "ring"], key=lambda p: -p.conf)
    for rm in (1, 2, 5):
        v = im.copy()
        for p in big[:rm]:
            x1, y1, x2, y2 = [int(max(0, a)) for a in p.box]
            v[y1:y2, x1:x2] = cv2.GaussianBlur(np.full_like(v[y1:y2, x1:x2], (38, 36, 48)), (5, 5), 0)
        r = cnt(v); print(f"   {rm} removed ->", {c: len(r[c]) for c in r}, flush=True)
    vis = im.copy()
    for p in base[0.2]:
        cv2.rectangle(vis, tuple(int(a) for a in p.box[:2]), tuple(int(a) for a in p.box[2:]), (0, 0, 255), 2)
    cv2.imwrite(str(T / f"out/count_{name[:4]}.jpg"), vis)
print("ms/picture", round(det.ms))
