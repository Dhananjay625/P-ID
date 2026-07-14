import argparse
import contextlib
import json
import os
import sys
from pathlib import Path

os.environ.setdefault("FLAGS_use_mkldnn", "0")
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")

ONNX_MODEL_DIR = Path(__file__).resolve().parent / "onnx-models"
ONNX_DET_MODEL = ONNX_MODEL_DIR / "det.onnx"
ONNX_REC_MODEL = ONNX_MODEL_DIR / "rec.onnx"
ONNX_CLS_MODEL = ONNX_MODEL_DIR / "cls.onnx"


def emit(payload, code=0):
    print(json.dumps(payload, separators=(",", ":")))
    raise SystemExit(code)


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

    use_onnx = ONNX_DET_MODEL.exists() and ONNX_REC_MODEL.exists() and ONNX_CLS_MODEL.exists()

    try:
        with contextlib.redirect_stdout(sys.stderr):
            try:
                if use_onnx:
                    ocr = PaddleOCR(
                        use_onnx=True,
                        det_model_dir=str(ONNX_DET_MODEL),
                        rec_model_dir=str(ONNX_REC_MODEL),
                        cls_model_dir=str(ONNX_CLS_MODEL),
                        use_angle_cls=True,
                        lang="en",
                        show_log=False
                    )
                else:
                    ocr = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
            except TypeError:
                ocr = PaddleOCR(
                    lang="en",
                    use_doc_orientation_classify=False,
                    use_doc_unwarping=False,
                    use_textline_orientation=False
                )
            if hasattr(ocr, "ocr"):
                raw = ocr.ocr(str(image_path), cls=True)
            else:
                raw = ocr.predict(str(image_path))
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
    if not raw:
        return []
    # PaddleOCR has returned both [page][line] and [line] shapes across versions.
    candidates = raw[0] if len(raw) == 1 and isinstance(raw[0], list) else raw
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
