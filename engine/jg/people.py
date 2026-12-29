"""People: YOLO11-pose + ByteTrack, one model per camera (each camera keeps its own track IDs).

Adapted from NetraIQ WorkPass desktop/engine/cabin_monitor.py `_gpu_pose` / `pose_track` (netraiqv3 workpass-pi
8368f6e): OpenVINO on the Intel graphics chip when models/<name>_openvino_model exists (about 9x less processor
time), falling back to the processor for good if the graphics card fails.

LICENCE: Ultralytics YOLO11 is AGPL-3.0. Fine for the pilot; a sold product needs an Ultralytics licence or a
switch to an Apache-2.0 detector (RT-DETR / RTMDet). See LICENSES-MODELS.md.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import numpy as np

log = logging.getLogger("people")

# COCO keypoints
NOSE, LEYE, REYE, LEAR, REAR, LSHO, RSHO, LELB, RELB, LWRI, RWRI, LHIP, RHIP, LKNE, RKNE, LANK, RANK = range(17)
SKELETON = [(LSHO, RSHO), (LSHO, LELB), (LELB, LWRI), (RSHO, RELB), (RELB, RWRI), (LSHO, LHIP), (RSHO, RHIP),
            (LHIP, RHIP), (LHIP, LKNE), (LKNE, LANK), (RHIP, RKNE), (RKNE, RANK)]


def enable_openvino_cache(cache_dir: Path, cpu_threads: int = 0):
    """Compiling the model for the Intel graphics chip takes ~40 s at full processor load at every start. OpenVINO can
    keep the compiled model in a folder: then only the very first start is slow. Ultralytics creates its own
    openvino.Core(), so the class is replaced by one that sets the cache folder."""
    try:
        import openvino as ov
        if getattr(ov.Core, "_jg_cache", None):
            return
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        base = ov.Core

        class CachedCore(base):  # type: ignore[misc, valid-type]
            _jg_cache = str(cache_dir)
            _jg_cpu_threads = int(cpu_threads)   # 0 = OpenVINO decides (all cores)

            def __init__(self, *a, **k):
                super().__init__(*a, **k)
                try:
                    self.set_property({"CACHE_DIR": self._jg_cache})
                    self.set_property("CPU", {"ENABLE_CPU_PINNING": False})     # else every model sits on the same few cores
                    if self._jg_cpu_threads:
                        self.set_property("CPU", {"INFERENCE_NUM_THREADS": self._jg_cpu_threads})
                except Exception:  # noqa: BLE001
                    pass

        ov.Core = CachedCore
    except Exception as e:  # noqa: BLE001
        log.warning("OpenVINO model cache not used: %s", e)


@dataclass
class Det:
    tid: int                      # track ID (per camera)
    box: np.ndarray               # x1, y1, x2, y2 in pixels of the analysed picture
    conf: float
    kps: np.ndarray               # 17 x 2
    kconf: np.ndarray             # 17


def devices(pref="auto") -> list[str]:
    """Where the person model can run, best first: the Intel graphics chip (OpenVINO 'xpu:N') and the processor.
    pref: auto | cpu | xpu | a list like 'xpu,cpu'. 'auto' = Intel graphics if present, plus the processor."""
    if isinstance(pref, (list, tuple)):
        return [str(d) for d in pref]
    pref = str(pref or "auto").lower()
    if pref not in ("auto", ""):
        return [d.strip() for d in pref.split(",") if d.strip()]
    out = []
    try:
        import openvino as ov
        core = ov.Core()
        for d in core.available_devices:
            if d.startswith("GPU") and "intel" in str(core.get_property(d, "FULL_DEVICE_NAME")).lower():
                out.append(f"xpu:{d.split('.')[1]}" if "." in d else "xpu")
                break
    except Exception:  # noqa: BLE001
        pass
    return out + ["cpu"]


class PoseDetector:
    """The person model on one device (no tracking: each camera keeps its own tracker, see camstate.py).
    OpenVINO model (models/<name>_openvino_model) on the Intel graphics ('xpu:N') or the processor ('cpu');
    the plain .pt on the processor if no OpenVINO export exists."""

    def __init__(self, models_dir: Path, weights: str, device="cpu", imgsz=640, conf=0.3):
        from ultralytics import YOLO
        self.YOLO = YOLO
        self.pt = Path(models_dir) / weights
        if not self.pt.exists():
            raise FileNotFoundError(f"person model missing: {self.pt} (run engine/tools/fetch_models.py)")
        self.imgsz, self.conf = int(imgsz), float(conf)
        ovd = self.pt.with_name(self.pt.stem + "_openvino_model")
        if (ovd / (self.pt.stem + ".xml")).exists():
            self.model, self.device = YOLO(str(ovd), task="pose"), device
            self.where = ("Intel graphics" if device.startswith("xpu") else "processor") + " (OpenVINO)"
        else:
            self.model, self.device, self.where = YOLO(str(self.pt), task="pose"), "cpu", "processor (PyTorch; run tools/export_openvino.py)"
        self.ms = 0.0
        log.info("[ok]  person model %s on the %s", self.pt.name, self.where)

    def detect(self, frame):
        import time
        t = time.perf_counter()
        r = self.model.predict(frame, imgsz=self.imgsz, conf=self.conf, classes=[0], verbose=False, device=self.device)[0]
        self.ms = 0.8 * self.ms + 0.2 * (time.perf_counter() - t) * 1000 if self.ms else (time.perf_counter() - t) * 1000
        return r
