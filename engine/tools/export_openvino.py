#!/usr/bin/env python3
"""Converts the person model to OpenVINO (runs on the Intel graphics chip; ~9x less processor time) into
models/<name>_openvino_model, next to the .pt, where jg/people.py finds it. Run once after tools/fetch_models.py:

    engine/.venv/Scripts/python engine/tools/export_openvino.py

Adapted from NetraIQ WorkPass engine/tools/export_openvino.py (output folder changed to the one the engine reads).
"""
import shutil
import sys
from pathlib import Path

from ultralytics import YOLO

MODELS = Path(__file__).resolve().parent.parent / "models"


def main() -> int:
    for name in ("yolo11n-pose",):
        pt = MODELS / f"{name}.pt"
        dest = MODELS / f"{name}_openvino_model"
        if not pt.exists() or (dest / f"{name}.xml").exists():
            continue
        print(f"exporting {pt.name} ...")
        made = Path(YOLO(str(pt)).export(format="openvino", imgsz=640))
        if made.resolve() != dest.resolve():
            shutil.rmtree(dest, ignore_errors=True)
            shutil.move(str(made), str(dest))
        print(f"ok    {dest.relative_to(MODELS)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
