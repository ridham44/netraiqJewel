# Models and datasets used by NetraIQ JewelGuard

**Status: pilot / evaluation build, not for sale until the flagged items are settled.** Check every licence again
before commercial use (design section 12).

## Models shipped with the engine (`engine/models/`, downloaded by `engine/tools/fetch_models.py`)

| File | What it does | Source | Licence | Can it be sold? |
|---|---|---|---|---|
| yolo11n-pose.pt (+ OpenVINO export) | people, 17 body points (wrists), tracking with ByteTrack | Ultralytics YOLO11 | AGPL-3.0 | **No**, not without an Ultralytics Enterprise licence; or replace it with an Apache-2.0 detector (RT-DETR / RTMDet + RTMPose) |
| face/face_detection_yunet_2023mar.onnx | face detector | OpenCV Zoo | MIT | Yes |
| face/face_recognition_sface_2021dec.onnx | staff face recogniser (light fallback) | OpenCV Zoo | Apache-2.0 | Yes |
| face/auraface_glintr100.onnx | staff face recogniser | fal.ai AuraFace-v1 (only this file of the repository) | Apache-2.0 | Yes |
| zeroshot/yolov8s-worldv2-jewel_openvino_model (YOLO-World v2 small, words "ring, bracelet, necklace, earring, jewelry tray" built in) | jewellery in hands and on the counter, live | Ultralytics export of Tencent AI Lab YOLO-World | AGPL-3.0 (Ultralytics) / GPL-3.0 (original) | **No**, not without a licence from both; replaced by the trained detector (M5) |
| zeroshot/owlv2-jewel (OWLv2 base ensemble, same words built in, OpenVINO) | counts a still tray | Google `owlv2-base-patch16-ensemble` | Apache-2.0 | Yes |
| hands/hand_landmarker.task | 21 points per hand | Google MediaPipe Hand Landmarker | Apache-2.0 | Yes |
| reid/person_reid_youtu_2021nov.onnx | the same person in another camera (appearance) | OpenCV Zoo (YouTu person ReID) | Apache-2.0 | Yes |

Planned (not shipped yet): a trained jewellery / tray detector (RT-DETR, Apache-2.0, M5), a concealment model (M4/M5).

## Datasets (training and testing only; never shipped)

| Dataset | Used for | Licence (as stated on the source page) | Notes |
|---|---|---|---|
| Kaggle `kipshidze/shoplifting-video-dataset` | replay tests of the engine; concealment experiments | CC BY 4.0 | credit the author. The uploader's licence label does not prove they own the footage: before training a model that is sold, confirm where the videos came from |
| Kaggle `sgsparsh06/suspicious-shoplifting-activity-detection` | candidate (concealment) | MIT | same check of where the footage came from |
| Kaggle `omarelg/shoplifting-videos-dataset` | candidate (concealment) | Apache-2.0 | same check |
| Kaggle `mohamedhisham20/shoplifting-dataset-2-0-4-labels` | named in the design | "other" (not stated) | **do not use for a product** until the licence is known |
| Kaggle `simuletic/cctv-shoplifting-detection-dataset-yolo-and-vlm` | candidate (pose) | CC BY-NC-SA 4.0 | **non-commercial**: experiments only |
| UCF-Crime / DCSASS | candidate | research only / CC BY-NC-SA 4.0 | **non-commercial**: experiments only |
| Roboflow Universe jewellery sets (design section 7) | detector pre-training (M5) | per project | check each before use |
| The client shop's own footage | the real training and test data | owned by the client; staff consent and DPDP notice | the source of the accuracy |
