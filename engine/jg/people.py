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


def enable_openvino_cache(cache_dir: Path):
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

            def __init__(self, *a, **k):
                super().__init__(*a, **k)
                try:
                    self.set_property({"CACHE_DIR": self._jg_cache})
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


class PeopleModel:
    def __init__(self, models_dir: Path, weights: str, tracker: Path, accel="auto", imgsz=640, conf=0.3):
        from ultralytics import YOLO
        self.YOLO = YOLO
        self.pt = Path(models_dir) / weights
        if not self.pt.exists():
            raise FileNotFoundError(f"person model missing: {self.pt} (run engine/tools/fetch_models.py)")
        self.tracker, self.imgsz, self.conf = str(tracker), int(imgsz), float(conf)
        self.model, self.device, self.where = self._gpu(accel)
        if self.model is None:
            self.model = YOLO(str(self.pt), task="pose")
        log.info("[ok]  person model %s on the %s", self.pt.name, self.where)

    def _gpu(self, accel):
        if str(accel).lower() in ("cpu", "off", "false", "0"):
            return None, None, "processor (accel: cpu)"
        ovd = self.pt.with_name(self.pt.stem + "_openvino_model")
        if not (ovd / (self.pt.stem + ".xml")).exists():
            return None, None, "processor (no OpenVINO model: run tools/export_openvino.py)"
        try:
            import openvino as ov
            core = ov.Core()
            gpus = [(d, str(core.get_property(d, "FULL_DEVICE_NAME"))) for d in core.available_devices if d.startswith("GPU")]
            intel = [g for g in gpus if "intel" in g[1].lower()]
            if not intel:
                return self.YOLO(str(ovd), task="pose"), "cpu", "processor (OpenVINO; no Intel graphics found)"
            d, name = intel[0]
            dev = f"xpu:{d.split('.')[1]}" if "." in d else "xpu"     # Ultralytics: 'xpu[:N]' = OpenVINO 'GPU[.N]'
            return self.YOLO(str(ovd), task="pose"), dev, f"graphics card: {name}"
        except Exception as ex:  # noqa: BLE001
            return None, None, f"processor (graphics card not usable: {str(ex)[:100]})"

    def track(self, frame) -> list[Det]:
        kw = dict(persist=True, tracker=self.tracker, imgsz=self.imgsz, conf=self.conf, classes=[0], verbose=False)
        try:
            r = self.model.track(frame, device=self.device, **kw)[0] if self.device else self.model.track(frame, **kw)[0]
        except Exception as ex:  # noqa: BLE001
            if self.device is None:
                raise
            log.warning("graphics card failed (%s): person model back on the processor", str(ex)[:160])
            self.model, self.device, self.where = self.YOLO(str(self.pt), task="pose"), None, "processor (graphics card failed)"
            r = self.model.track(frame, **kw)[0]
        out: list[Det] = []
        if r.boxes is None or r.boxes.id is None:
            return out
        ids = r.boxes.id.int().tolist()
        boxes = r.boxes.xyxy.cpu().numpy()
        confs = r.boxes.conf.cpu().numpy()
        kxy = r.keypoints.xy.cpu().numpy() if r.keypoints is not None else np.zeros((len(ids), 17, 2))
        kcf = r.keypoints.conf.cpu().numpy() if r.keypoints is not None and r.keypoints.conf is not None else np.ones((len(ids), 17))
        for tid, b, c, k, kc in zip(ids, boxes, confs, kxy, kcf):
            out.append(Det(int(tid), b, float(c), k, kc))
        return out
