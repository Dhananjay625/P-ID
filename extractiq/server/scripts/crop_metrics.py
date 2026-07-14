import argparse
import json
from pathlib import Path


def emit(payload, code=0):
    print(json.dumps(payload, separators=(",", ":")))
    raise SystemExit(code)


def main():
    parser = argparse.ArgumentParser(description="Measure blank-space metrics for a page-image crop.")
    parser.add_argument("--image-path", required=True)
    parser.add_argument("--box-json", required=True)
    args = parser.parse_args()

    try:
        from PIL import Image, ImageFilter, ImageStat
    except ImportError as exc:
        emit({"ok": False, "error": {"code": "PILLOW_MISSING", "message": "Install Pillow to measure crop metrics.", "detail": str(exc)}}, 2)

    try:
        image = Image.open(Path(args.image_path)).convert("L")
        box = json.loads(args.box_json)
        left = max(0, int(float(box.get("x", 0))))
        top = max(0, int(float(box.get("y", 0))))
        right = min(image.width, left + max(1, int(float(box.get("width", 0)))))
        bottom = min(image.height, top + max(1, int(float(box.get("height", 0)))))
        crop = image.crop((left, top, right, bottom))
        pixels = list(crop.getdata())
        total = max(1, len(pixels))
        non_white = sum(1 for value in pixels if value < 245)
        edges = crop.filter(ImageFilter.FIND_EDGES)
        edge_pixels = sum(1 for value in edges.getdata() if value > 28)
        stat = ImageStat.Stat(crop)
        contrast = float(stat.stddev[0] if stat.stddev else 0)
        emit({
            "ok": True,
            "metrics": {
                "nonWhitePixelPercentage": (non_white / total) * 100,
                "edgeDensity": (edge_pixels / total) * 100,
                "contrast": contrast
            }
        })
    except Exception as exc:
        emit({"ok": False, "error": {"code": "CROP_METRICS_FAILED", "message": "Could not measure crop metrics.", "detail": str(exc)}}, 1)


if __name__ == "__main__":
    main()
