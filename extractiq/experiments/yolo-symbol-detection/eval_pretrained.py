"""Task #13 — score the pretrained ch-hristov/p-id-symbols best.pt (YOLOv5m) vs ExtractIQ's
hand-annotated ground-truth page, WITHOUT retraining or Kaggle credentials.

Why tiling. The GT page is 3969x2806 px and the annotated symbols are ~30 px wide. YOLOv5's
AutoShape downscales the long side to imgsz (default 640) before inference, which would shrink a
30 px valve to ~5 px and destroy it. So we slice the page into overlapping tiles and run each tile
at its NATIVE resolution (no downscale), then map boxes back to full-page px and de-duplicate the
overlap seams with a global class-agnostic NMS. This is the standard way to run a small-object
detector on a large engineering drawing.

The model's class names come back as bare indices (the checkpoint stored no strings), so we attach
the human names from the sibling dataset.yaml purely for the readable report; the IoU scorer itself
is class-agnostic (it matches any box against any truth symbol by overlap), so mislabeled classes
never inflate recall — a detection only counts if it lands tightly on a real symbol.

Output: pretrained_symbols.json in this folder, in the exact schema score_iou.py consumes
({"symbols":[{"type","class_id","bbox":{x,y,width,height},"confidence"}]}), then run that scorer.

Usage:
    .venv-ocr/bin/python experiments/yolo-symbol-detection/eval_pretrained.py \
        [--conf 0.25] [--tile 1024] [--overlap 256] [--imgsz 1024]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import cv2
import torch
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
WEIGHTS = HERE / "raw" / "p-id-symbols" / "best.pt"
DATASET_YAML = HERE / "raw" / "p-id-symbols" / "dataset.yaml"
PAGE = REPO_ROOT / "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"
OUT_JSON = HERE / "pretrained_symbols.json"


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--conf", type=float, default=0.25, help="confidence threshold")
    p.add_argument("--iou", type=float, default=0.45, help="per-tile NMS IoU (model side)")
    p.add_argument("--tile", type=int, default=1024, help="tile size in full-res px")
    p.add_argument("--overlap", type=int, default=256, help="tile overlap in px")
    p.add_argument("--imgsz", type=int, default=1024, help="inference size per tile (native = tile)")
    p.add_argument("--merge-iou", type=float, default=0.5, help="global cross-tile NMS IoU")
    return p.parse_args()


def load_class_names() -> dict:
    if not DATASET_YAML.exists():
        return {}
    data = yaml.safe_load(DATASET_YAML.read_text())
    return {int(k): str(v) for k, v in (data.get("names") or {}).items()}


def tile_origins(width: int, height: int, tile: int, overlap: int):
    step = tile - overlap
    xs = list(range(0, max(1, width - overlap), step))
    ys = list(range(0, max(1, height - overlap), step))
    # Ensure the last tile reaches the far edge.
    if xs[-1] + tile < width:
        xs.append(width - tile)
    if ys[-1] + tile < height:
        ys.append(height - tile)
    for oy in ys:
        for ox in xs:
            yield max(0, ox), max(0, oy)


def global_nms(dets, iou_thr):
    """Class-agnostic greedy NMS over (x0,y0,x1,y1,conf,cls) tuples. Highest conf wins a cluster."""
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
    if not WEIGHTS.exists():
        sys.exit(f"ABORT: weights not found: {WEIGHTS}\nClone ch-hristov/p-id-symbols into raw/ first.")
    if not PAGE.exists():
        sys.exit(f"ABORT: ground-truth page not found: {PAGE}")

    names = load_class_names()
    img = cv2.imread(str(PAGE))  # BGR
    if img is None:
        sys.exit(f"ABORT: cv2 could not read {PAGE}")
    h, w = img.shape[:2]
    rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)

    model = torch.hub.load("ultralytics/yolov5", "custom", path=str(WEIGHTS), trust_repo=True)
    model.conf = args.conf
    model.iou = args.iou

    origins = list(tile_origins(w, h, args.tile, args.overlap))
    print(f"page {w}x{h}, {len(origins)} tiles of {args.tile}px (overlap {args.overlap}), "
          f"conf>={args.conf}", flush=True)

    raw = []
    for i, (ox, oy) in enumerate(origins):
        crop = rgb[oy:oy + args.tile, ox:ox + args.tile]
        res = model(crop, size=args.imgsz)
        for *xyxy, conf, cls in res.xyxy[0].tolist():
            x0, y0, x1, y1 = xyxy
            raw.append((x0 + ox, y0 + oy, x1 + ox, y1 + oy, float(conf), int(cls)))
        if (i + 1) % 5 == 0 or i + 1 == len(origins):
            print(f"  tile {i + 1}/{len(origins)} — running total raw dets: {len(raw)}", flush=True)

    merged = global_nms(raw, args.merge_iou)
    print(f"raw {len(raw)} -> {len(merged)} after cross-tile NMS", flush=True)

    symbols = []
    for x0, y0, x1, y1, conf, cls in merged:
        symbols.append({
            "type": names.get(cls, str(cls)),
            "class_id": cls,
            "bbox": {"x": round(x0, 1), "y": round(y0, 1),
                     "width": round(x1 - x0, 1), "height": round(y1 - y0, 1)},
            "confidence": round(conf, 4),
        })

    OUT_JSON.write_text(json.dumps(
        {"ok": True, "model": "ch-hristov/p-id-symbols best.pt (YOLOv5m)",
         "page": str(PAGE.relative_to(REPO_ROOT)),
         "params": {"conf": args.conf, "tile": args.tile, "overlap": args.overlap,
                    "imgsz": args.imgsz, "merge_iou": args.merge_iou},
         "symbols": symbols}, indent=1))
    print(f"wrote {len(symbols)} symbols -> {OUT_JSON.relative_to(REPO_ROOT)}", flush=True)


if __name__ == "__main__":
    main()
