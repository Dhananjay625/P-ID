"""P&ID symbol detector backed by the pretrained ch-hristov/p-id-symbols YOLOv5m model.

Drop-in replacement for detect_symbols.py: SAME CLI (--image-path --document-id --page-number)
and SAME stdout contract ({"ok":true,"symbols":[{type,bbox:{x,y,width,height},confidence,id}]}),
so server/lib/symbolDetection.js can call either script interchangeably.

Why tiling. The rendered page is ~3969x2806 px and symbols are ~30 px wide; YOLOv5 downscales the
long side to imgsz before inference, which would erase symbols that small. So we slice the page into
overlapping native-resolution tiles, run each tile, map boxes back to full-page px, and de-duplicate
the seams with a class-agnostic NMS. This is the same approach validated in
experiments/yolo-symbol-detection/eval_pretrained.py (task #13: 15-16/16 valve recall vs the classical
detector's 0/16). Kept self-contained here because server/ must not import from experiments/.

Weights are the 371 MB best.pt from the git-ignored clone; override the path with PID_YOLO_WEIGHTS.
On any failure (missing weights, torch/hub unavailable) it emits {"ok":false,...} and exits non-zero,
which the Node runner surfaces as a warning so the pipeline continues OCR-only rather than crashing.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_WEIGHTS = REPO_ROOT / "experiments/yolo-symbol-detection/raw/p-id-symbols/best.pt"

# Map each YOLOv5 class index (from raw/p-id-symbols/dataset.yaml) to (group, type). The group is a
# coarse ExtractIQ-facing bucket; the type keeps the specific symbol name for reviewer context.
# NOTE: the pretrained model's CLASS labels are noisy (see task #13 write-up) — localization is
# strong, per-class naming is not — so downstream logic should lean on `group` and the box, not trust
# the fine `type` as authoritative. Class 0 (Not_used) is dropped.
CLASS_MAP = {
    1: ("valve", "gate_valve"), 2: ("valve", "ball_valve"), 3: ("valve", "globe_valve_no"),
    4: ("valve", "gate_valve_no"), 5: ("valve", "globe_valve_no"), 6: ("valve", "butterfly_valve"),
    7: ("valve", "plug_valve"), 8: ("valve", "check_valve"), 9: ("valve", "diaphragm_valve"),
    10: ("valve", "needle_valve"), 11: ("valve", "half_filled_gate_valve"), 12: ("valve", "gate_valve_nc"),
    13: ("valve", "globe_valve_nc"), 14: ("valve", "control_valve"), 15: ("valve", "rotary_valve"),
    16: ("valve", "ball_valve_nc"),
    17: ("blind", "paddle_blind"), 18: ("blind", "spectacle_blind_closed"), 19: ("blind", "spectacle_blind_open"),
    20: ("reducer", "reducer"), 21: ("flange", "flange_or_nozzle"), 22: ("rupture_disk", "rupture_disk"),
    23: ("pipe_insulation", "pipe_insulation_or_tracing"), 24: ("flow_arrow", "flow_arrow"),
    25: ("sight_glass", "sight_glass"),
    26: ("instrument", "instrument_field"), 27: ("instrument", "instrument_field"),
    28: ("instrument", "instrument_panel"), 29: ("instrument", "instrument_aux_panel"),
    31: ("instrument", "instrument_panel"),
    30: ("box", "box"), 32: ("box", "box"),
}


def emit(payload, code=0):
    print(json.dumps(payload))
    sys.exit(code)


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--image-path", required=True)
    p.add_argument("--document-id", default="")
    p.add_argument("--page-number", type=int, default=1)
    p.add_argument("--conf", type=float, default=float(os.environ.get("PID_YOLO_CONF", "0.25")))
    p.add_argument("--tile", type=int, default=int(os.environ.get("PID_YOLO_TILE", "1024")))
    p.add_argument("--overlap", type=int, default=int(os.environ.get("PID_YOLO_OVERLAP", "256")))
    p.add_argument("--merge-iou", type=float, default=0.5)
    return p.parse_args()


def tile_origins(width, height, tile, overlap):
    step = max(1, tile - overlap)
    xs = list(range(0, max(1, width - overlap), step))
    ys = list(range(0, max(1, height - overlap), step))
    if xs[-1] + tile < width:
        xs.append(width - tile)
    if ys[-1] + tile < height:
        ys.append(height - tile)
    for oy in ys:
        for ox in xs:
            yield max(0, ox), max(0, oy)


def global_nms(dets, iou_thr):
    """Class-agnostic greedy NMS over (x0,y0,x1,y1,conf,cls); highest conf wins a cluster."""
    dets = sorted(dets, key=lambda d: d[4], reverse=True)
    kept = []
    for d in dets:
        drop = False
        for k in kept:
            ix0, iy0 = max(d[0], k[0]), max(d[1], k[1])
            ix1, iy1 = min(d[2], k[2]), min(d[3], k[3])
            iw, ih = ix1 - ix0, iy1 - iy0
            if iw <= 0 or ih <= 0:
                continue
            inter = iw * ih
            au = (d[2] - d[0]) * (d[3] - d[1])
            bu = (k[2] - k[0]) * (k[3] - k[1])
            if inter / (au + bu - inter) >= iou_thr:
                drop = True
                break
        if not drop:
            kept.append(d)
    return kept


def main() -> None:
    args = parse_args()
    weights = Path(os.environ.get("PID_YOLO_WEIGHTS", str(DEFAULT_WEIGHTS)))
    if not weights.exists():
        emit({"ok": False, "error": {"code": "YOLO_WEIGHTS_MISSING",
              "message": "Pretrained YOLO weights not found; set PID_YOLO_WEIGHTS.",
              "detail": str(weights)}}, 2)
    if not Path(args.image_path).exists():
        emit({"ok": False, "error": {"code": "IMAGE_MISSING",
              "message": "Page image not found.", "detail": args.image_path}}, 2)

    try:
        import cv2
        import torch
    except Exception as exc:  # noqa: BLE001 — torch/cv2 are heavy optional deps
        emit({"ok": False, "error": {"code": "YOLO_DEPS_MISSING",
              "message": "Install torch + ultralytics + opencv into the OCR venv to run YOLO detection.",
              "detail": str(exc)}}, 2)

    img = cv2.imread(args.image_path)
    if img is None:
        emit({"ok": False, "error": {"code": "IMAGE_UNREADABLE",
              "message": "cv2 could not read the page image.", "detail": args.image_path}}, 2)
    h, w = img.shape[:2]
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)

    try:
        model = torch.hub.load("ultralytics/yolov5", "custom", path=str(weights), trust_repo=True,
                               verbose=False)
    except Exception as exc:  # noqa: BLE001
        emit({"ok": False, "error": {"code": "YOLO_LOAD_FAILED",
              "message": "Could not load the YOLOv5 checkpoint via torch.hub.",
              "detail": str(exc)}}, 2)
    model.conf = args.conf
    model.iou = 0.45

    raw = []
    for ox, oy in tile_origins(w, h, args.tile, args.overlap):
        crop = rgb[oy:oy + args.tile, ox:ox + args.tile]
        res = model(crop, size=args.tile)
        for *xyxy, conf, cls in res.xyxy[0].tolist():
            x0, y0, x1, y1 = xyxy
            raw.append((x0 + ox, y0 + oy, x1 + ox, y1 + oy, float(conf), int(cls)))

    symbols = []
    for index, (x0, y0, x1, y1, conf, cls) in enumerate(global_nms(raw, args.merge_iou)):
        if cls not in CLASS_MAP:  # Not_used / unknown index
            continue
        group, type_name = CLASS_MAP[cls]
        x, y = round(x0), round(y0)
        symbols.append({
            "type": type_name,
            "group": group,
            "bbox": {"x": x, "y": y, "width": round(x1 - x0), "height": round(y1 - y0)},
            "confidence": round(conf * 100),
            "documentId": args.document_id,
            "pageNumber": args.page_number,
            # Include the enumeration index: two same-type symbols can round to the same (x, y)
            # after NMS, and the id is a DB primary key — without the index they collide and the
            # whole page's insert aborts (UNIQUE constraint).
            "id": f"sym-{type_name}-{x}-{y}-{index}",
        })

    emit({"ok": True, "symbols": symbols})


if __name__ == "__main__":
    main()
