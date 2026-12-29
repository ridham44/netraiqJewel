#!/usr/bin/env python3
"""Downloads the pre-trained models the JewelGuard engine uses into engine/models (skips files already there).
Build PC only; the client PC gets them in the installer and needs no internet.

    engine/.venv/Scripts/python engine/tools/fetch_models.py

Licences: see LICENSES-MODELS.md (Ultralytics YOLO = AGPL-3.0, flagged; the face models are MIT / Apache-2.0).
"""
import shutil
import sys
import urllib.request
from pathlib import Path

MODELS = Path(__file__).resolve().parent.parent / "models"
R = "https://github.com/ultralytics/assets/releases/download/v8.3.0"
FILES = {
    # people + 17 body points + tracking (M1); wrists for piece-in-hand and concealment (M2-M4)
    "yolo11n-pose.pt": f"{R}/yolo11n-pose.pt",
    # faces: detector (MIT) + recognisers (Apache-2.0), as WorkPass
    "face/face_detection_yunet_2023mar.onnx": "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    "face/face_recognition_sface_2021dec.onnx": "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    # AuraFace (fal.ai, Apache-2.0): only this file of the repository is used (its other files are non-commercial)
    "face/auraface_glintr100.onnx": "https://huggingface.co/fal/AuraFace-v1/resolve/main/glintr100.onnx",
    # 21 points per hand on the overhead camera (M2): MediaPipe Hand Landmarker (Google, Apache-2.0)
    "hands/hand_landmarker.task": "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
    # the same person in another camera (appearance), as WorkPass: OpenCV Zoo YouTu person ReID (Apache-2.0)
    "reid/person_reid_youtu_2021nov.onnx": "https://github.com/opencv/opencv_zoo/raw/main/models/person_reid_youtureid/person_reid_youtu_2021nov.onnx",
}


def download(url: str, dest: Path) -> bool:
    part = dest.with_suffix(dest.suffix + ".part")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "jewelguard-build"})
        with urllib.request.urlopen(req, timeout=300) as r, open(part, "wb") as f:
            shutil.copyfileobj(r, f)
        part.replace(dest)
        return True
    except Exception as e:  # noqa: BLE001
        print(f"  failed {url}: {e}")
        part.unlink(missing_ok=True)
        return False


def main() -> int:
    bad = 0
    for name, url in FILES.items():
        dest = MODELS / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists() and dest.stat().st_size > 0:
            print(f"have  {name}")
            continue
        if download(url, dest):
            print(f"ok    {name} ({dest.stat().st_size // 1024} KB)")
        else:
            print(f"FAIL  {name}")
            bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
