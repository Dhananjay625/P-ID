import argparse
import contextlib
import json
import os
import sys
from pathlib import Path

os.environ.setdefault("FLAGS_use_mkldnn", "0")
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

# Legacy PP-OCRv4-era ONNX models (only used by the PaddleOCR 2.x fallback path).
ONNX_MODEL_DIR = Path(__file__).resolve().parent / "onnx-models"
ONNX_DET_MODEL = ONNX_MODEL_DIR / "det.onnx"
ONNX_REC_MODEL = ONNX_MODEL_DIR / "rec.onnx"
ONNX_CLS_MODEL = ONNX_MODEL_DIR / "cls.onnx"


def emit(payload, code=0):
    print(json.dumps(payload, separators=(",", ":")))
    raise SystemExit(code)


def build_ocr(PaddleOCR):
    """Construct a PaddleOCR reader.

    Primary path is PaddleOCR 3.x / PP-OCRv5. We pin the *mobile* det+rec models on
    purpose: PP-OCRv5's default is the *server* pair, which is far too slow on CPU for
    the 60 s/tile production timeout (server predict measured ~minutes/tile vs ~9 s for
    mobile). The text-line orientation classifier is enabled so 0/180 rotated lines are
    read correctly, and PP-OCRv5 detection adds the rotated/vertical text handling the
    old use_angle_cls path lacked. Falls back to the PaddleOCR 2.x constructor so the
    script still runs against the legacy ONNX env if PYTHON points there.
    """
    try:
        return PaddleOCR(
            text_detection_model_name="PP-OCRv5_mobile_det",
            text_recognition_model_name="PP-OCRv5_mobile_rec",
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=True,
        )
    except TypeError:
        # PaddleOCR 2.x (PP-OCRv4-era). Prefer the bundled ONNX models when present.
        use_onnx = ONNX_DET_MODEL.exists() and ONNX_REC_MODEL.exists() and ONNX_CLS_MODEL.exists()
        if use_onnx:
            return PaddleOCR(
                use_onnx=True,
                det_model_dir=str(ONNX_DET_MODEL),
                rec_model_dir=str(ONNX_REC_MODEL),
                cls_model_dir=str(ONNX_CLS_MODEL),
                use_angle_cls=True,
                lang="en",
                show_log=False,
            )
        return PaddleOCR(use_angle_cls=True, lang="en", show_log=False)


def run_reader(ocr, image_path):
    """Invoke the reader and return its raw result across PaddleOCR 2.x/3.x APIs."""
    if hasattr(ocr, "predict"):
        return ocr.predict(str(image_path))
    return ocr.ocr(str(image_path), cls=True)


def main():
    parser = argparse.ArgumentParser(description="Run PaddleOCR on one image and return JSON only.")
    parser.add_argument("--image-path", required=True)
    parser.add_argument("--document-id", required=True)
    parser.add_argument("--page-number", required=True, type=int)
    parser.add_argument("--source-tile-id", required=True)
    args = parser.parse_args()

    image_path = Path(args.image_path)
    if not image_path.exists():
        emit({"ok": False, "error": {"code": "IMAGE_NOT_FOUND", "message": "OCR image path does not exist.", "imagePath": str(image_path)}}, 1)

    try:
        with contextlib.redirect_stdout(sys.stderr):
            from paddleocr import PaddleOCR
    except ImportError as exc:
        emit({
            "ok": False,
            "error": {
                "code": "PADDLEOCR_MISSING",
                "message": "PaddleOCR is not installed. Install PaddleOCR in the Python environment used by ExtractIQ before running OCR.",
                "detail": str(exc)
            }
        }, 2)

    try:
        with contextlib.redirect_stdout(sys.stderr):
            ocr = build_ocr(PaddleOCR)
            raw = run_reader(ocr, image_path)
        results = []
        for index, item in enumerate(flatten_paddle_result(raw), start=1):
            box_points, text, confidence = item
            bbox = polygon_to_bbox(box_points)
            cleaned = " ".join(str(text or "").split())
            if not cleaned:
                continue
            results.append({
                "id": f"ocr-{args.source_tile_id}-{index}",
                "documentId": args.document_id,
                "pageNumber": args.page_number,
                "sourceTileId": args.source_tile_id,
                "rawText": str(text or ""),
                "cleanedText": cleaned,
                "bbox": bbox,
                "confidence": float(confidence or 0),
                "provider": "paddleocr"
            })
        emit({"ok": True, "results": results})
    except Exception as exc:
        emit({"ok": False, "error": {"code": "PADDLEOCR_FAILED", "message": "PaddleOCR processing failed.", "detail": str(exc)}}, 1)


def flatten_paddle_result(raw):
    """Normalize PaddleOCR output into [(polygon_points, text, confidence)].

    Handles two families:
    - PaddleOCR 3.x predict(): a list of OCRResult dicts, each carrying parallel
      lists rec_texts / rec_scores and per-line polygons rec_polys (falling back to
      the xyxy rec_boxes).
    - PaddleOCR 2.x ocr(): the classic [page][line] or [line] nesting of
      [box, [text, conf]].
    """
    if not raw:
        return []

    lines = []
    for item in raw:
        if isinstance(item, dict) and "rec_texts" in item:
            lines.extend(_flatten_ocr_result_dict(item))
        else:
            lines.extend(_flatten_legacy_page(item if isinstance(item, list) else raw))
            if not isinstance(item, list):
                # `raw` was a single legacy page, not a list of pages — stop after one pass.
                break
    return lines


def _flatten_ocr_result_dict(result):
    texts = result.get("rec_texts") or []
    scores = result.get("rec_scores") or []
    polys = result.get("rec_polys")
    if polys is None or len(polys) == 0:
        polys = result.get("rec_boxes")
    lines = []
    for idx, text in enumerate(texts):
        confidence = scores[idx] if idx < len(scores) else 0
        points = _points_from_geometry(polys[idx]) if polys is not None and idx < len(polys) else []
        lines.append((points, text, confidence))
    return lines


def _points_from_geometry(geometry):
    """Accept a polygon (list of [x, y]) or an xyxy box; return polygon points."""
    values = geometry.tolist() if hasattr(geometry, "tolist") else geometry
    if not values:
        return []
    # xyxy box -> the four corners.
    if not isinstance(values[0], (list, tuple)) and len(values) == 4:
        left, top, right, bottom = (float(v) for v in values)
        return [[left, top], [right, top], [right, bottom], [left, bottom]]
    return [[float(point[0]), float(point[1])] for point in values]


def _flatten_legacy_page(candidates):
    lines = []
    for line in candidates:
        if not line or len(line) < 2:
            continue
        box = line[0]
        text_conf = line[1]
        if not isinstance(text_conf, (list, tuple)) or len(text_conf) < 2:
            continue
        lines.append((box, text_conf[0], text_conf[1]))
    return lines


def polygon_to_bbox(points):
    if not points:
        return {"x": 0.0, "y": 0.0, "width": 0.0, "height": 0.0}
    xs = [float(point[0]) for point in points]
    ys = [float(point[1]) for point in points]
    left = min(xs)
    top = min(ys)
    right = max(xs)
    bottom = max(ys)
    return {
        "x": left,
        "y": top,
        "width": max(0.0, right - left),
        "height": max(0.0, bottom - top)
    }


if __name__ == "__main__":
    main()
