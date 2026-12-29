"""Zero-shot detectors with a FIXED vocabulary -> OpenVINO in engine/models/zeroshot (build PC only: the text part of the
model is computed here once, so the client PC needs no text encoder, no transformers, no internet).

    training/.venv/Scripts/python training/export_zeroshot.py world | owl

  world  YOLO-World small (AGPL-3.0): live pieces      -> yolov8s-worldv2-jewel_openvino_model/
  owl    OWLv2 base (Apache-2.0): counts trays         -> owlv2-jewel/{model.xml, model.bin, classes.json}
"""
import json
import shutil
import sys
from pathlib import Path

T = Path(__file__).resolve().parent
DEST = T.parent / "engine" / "models" / "zeroshot"
CLASSES = ["ring", "bracelet", "necklace", "earring", "jewelry tray"]


def world(imgsz=640):
    from ultralytics import YOLOWorld
    m = YOLOWorld(str(T / "weights" / "yolov8s-worldv2.pt"))
    m.set_classes(CLASSES)
    pt = T / "weights" / "yolov8s-worldv2-jewel.pt"
    m.save(str(pt))
    made = Path(YOLOWorld(str(pt)).export(format="openvino", imgsz=imgsz, half=True, dynamic=False))
    dest = DEST / "yolov8s-worldv2-jewel_openvino_model"
    shutil.rmtree(dest, ignore_errors=True)
    DEST.mkdir(parents=True, exist_ok=True)
    shutil.move(str(made), str(dest))
    print("ok", dest)


def owl(size=640):
    import torch  # first: brings the VC++ runtime files openvino needs
    import openvino as ov
    from transformers import Owlv2ForObjectDetection, Owlv2Processor
    mid = "google/owlv2-base-patch16-ensemble"
    pr, m = Owlv2Processor.from_pretrained(mid), Owlv2ForObjectDetection.from_pretrained(mid).eval()
    tok = pr(text=[[f"a photo of a {c}" for c in CLASSES]], return_tensors="pt")

    class ImageOnly(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.m = m
            with torch.no_grad():
                e = m.owlv2.get_text_features(input_ids=tok["input_ids"], attention_mask=tok["attention_mask"])
                e = e if torch.is_tensor(e) else e.pooler_output
                self.register_buffer("q", (e / e.norm(dim=-1, keepdim=True))[None])

        def forward(self, pixels):
            fmap = self.m.image_embedder(pixel_values=pixels, interpolate_pos_encoding=True)[0]
            b, h, w, d = fmap.shape
            feats = fmap.reshape(b, h * w, d)
            logits, _ = self.m.class_predictor(feats, self.q, None)
            return logits.sigmoid(), self.m.box_predictor(feats, fmap, True)

    x = torch.rand(1, 3, size, size)
    w = ImageOnly().eval()
    with torch.no_grad():
        ref = w(x)
        full = m(input_ids=tok["input_ids"], attention_mask=tok["attention_mask"], pixel_values=x, interpolate_pos_encoding=True)
        print("image-only vs full model, largest score difference:", float((ref[0] - full.logits.sigmoid()).abs().max()))
        om = ov.convert_model(torch.export.export(w, (x,)))     # torch 2.16 has no jit.trace any more
    d = DEST / "owlv2-jewel"
    d.mkdir(parents=True, exist_ok=True)
    ov.save_model(om, str(d / "model.xml"), compress_to_fp16=True)
    ip = pr.image_processor
    (d / "classes.json").write_text(json.dumps({"classes": CLASSES, "size": size, "mean": list(ip.image_mean), "std": list(ip.image_std)}))
    import numpy as np
    got = ov.Core().compile_model(om, "CPU")([x.numpy()])
    print("OpenVINO vs PyTorch, largest score difference:", float(np.abs(got[0] - ref[0].numpy()).max()))
    print("ok", d, (d / "model.bin").stat().st_size // 2 ** 20, "MB")


{"world": world, "owl": owl}[sys.argv[1]]()
