"""
STEP B experiment (standalone; NOT wired into the pipeline). Adapts Shteriyanov (TU/e MSc 2023)'s
"detect at multiple scales, merge with NMS" insight to our CLASSICAL detector: run the SAME tuned
Hough + polygon logic from detect_symbols.py at several page scales, rescale every detection back to
original-page coordinates, and merge across scales with IoU non-maximum suppression.

No new detector logic and no new dependency: the per-scale detection is detect_symbols.py's own
functions, imported (so Step A's tune -- param2=22 + circularity gate -- is inherited automatically
and A/B stays honest). The ONLY additions here are the scale loop, coordinate rescaling, and NMS.

WHY 100/75/50%: the circle detector's radius window is min/max_radius = 9..42 * internal_scale
(detect_symbols.py). A symbol smaller than that band at native resolution falls into it when the page
is fed at a smaller factor, so 0.75 and 0.5 probe progressively smaller-rendered symbols. Below ~0.5
the working image (this page is 3969 px -> 1984 px at 0.5, already under the detector's 1800 px
internal clamp) starts destroying thin balloon outlines, so 0.5 is the floor. Stated, not assumed.
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import detect_symbols as ds  # noqa: E402  (reuse the tuned per-scale detectors)

SCALES = (1.0, 0.75, 0.5)
NMS_IOU = 0.45  # same overlap threshold detect_symbols.dedupe_symbols uses for circles


def emit(payload, code=0):
    print(json.dumps(payload))
    sys.exit(code)


def rescale_symbol(symbol, factor, image_width, image_height):
    """Map a detection made on the factor-scaled image back to full-res page coordinates."""
    box = symbol["bbox"]
    inv = 1.0 / factor
    rescaled = ds.clamp_box(
        box["x"] * inv, box["y"] * inv, box["width"] * inv, box["height"] * inv,
        image_width, image_height,
    )
    out = dict(symbol)
    out["bbox"] = rescaled
    out["detectedScale"] = factor
    return out


def nms(symbols, iou_threshold):
    """Greedy IoU non-maximum suppression, highest confidence first. Ties broken by the input order
    (stable). Reuses detect_symbols.iou -- no new geometry, no new dependency."""
    ordered = sorted(symbols, key=lambda s: s["confidence"], reverse=True)
    kept = []
    for symbol in ordered:
        if all(ds.iou(symbol["bbox"], other["bbox"]) < iou_threshold for other in kept):
            kept.append(symbol)
    return kept


def detect_at_scale(cv2, image, factor):
    """Run both tuned detectors on the page rendered at `factor`; return detections in full-res px."""
    height, width = image.shape[:2]
    if factor == 1.0:
        scaled = image
    else:
        scaled = cv2.resize(image, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
    sh, sw = scaled.shape[:2]
    max_dim = max(sw, sh)
    internal_scale = min(1.0, 1800.0 / max(1, max_dim))
    circles = ds.detect_instrument_circles(cv2, scaled, internal_scale, sw, sh)
    valves = ds.detect_valve_like_symbols(cv2, scaled, internal_scale, sw, sh)
    return [rescale_symbol(s, factor, width, height) for s in circles + valves]


def main():
    parser = argparse.ArgumentParser(description="Multi-scale P&ID symbol detection (experiment).")
    parser.add_argument("--image-path", required=True)
    parser.add_argument("--document-id", required=True)
    parser.add_argument("--page-number", type=int, required=True)
    args = parser.parse_args()

    try:
        import cv2
    except Exception as exc:
        emit({"ok": False, "error": {"code": "OPENCV_MISSING", "message": str(exc)}}, 2)

    image = cv2.imread(args.image_path, cv2.IMREAD_GRAYSCALE)
    if image is None:
        emit({"ok": False, "error": {"code": "IMAGE_READ_FAILED"}}, 1)

    per_scale = {}
    pooled = []
    for factor in SCALES:
        detections = detect_at_scale(cv2, image, factor)
        per_scale[str(factor)] = len(detections)
        pooled.extend(detections)

    merged = []
    for symbol_type in ("instrument_circle", "valve_or_inline_symbol"):
        merged.extend(nms([s for s in pooled if s["type"] == symbol_type], NMS_IOU))

    for symbol in merged:
        symbol["documentId"] = args.document_id
        symbol["pageNumber"] = args.page_number
        symbol["id"] = f"sym-{symbol['type']}-{symbol['bbox']['x']}-{symbol['bbox']['y']}"

    emit({
        "ok": True,
        "symbols": merged,
        "scales": list(SCALES),
        "nmsIou": NMS_IOU,
        "pooledBeforeNms": len(pooled),
        "perScaleDetections": per_scale,
    })


if __name__ == "__main__":
    main()
