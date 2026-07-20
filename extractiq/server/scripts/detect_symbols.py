import argparse
import json
import math
import sys


def emit(payload, code=0):
    print(json.dumps(payload))
    sys.exit(code)


def clamp_box(x, y, width, height, image_width, image_height):
    left = max(0, int(round(x)))
    top = max(0, int(round(y)))
    right = min(image_width, int(round(x + width)))
    bottom = min(image_height, int(round(y + height)))
    return {
        "x": left,
        "y": top,
        "width": max(0, right - left),
        "height": max(0, bottom - top),
    }


# Circle-detector precision tune (2026-07-17, experiments/multiscale-detection). Applies the fix
# CHANGELOG.md diagnosed on 2026-07-16 ("raise param2, add a circularity / fill-ratio test so text
# loops stop registering") with values measured by tune_hough.py on doc-1784027324373-w7og0evs p1:
# param2 18->22 plus a perimeter-support gate >=0.2 drive the 36 notes/stamp-zone false circles to 0
# while keeping all 8/8 hand-annotated balloons. Both levers pull weight -- param2=22 alone still
# leaves 7 false circles; the circularity gate removes exactly those.
HOUGH_PARAM2 = 22
CIRCULARITY_MIN_SUPPORT = 0.2
CIRCULARITY_SAMPLES = 36
CIRCULARITY_RADIAL_TOLERANCE = 2
INK_THRESHOLD = 128


def perimeter_support(ink, cx, cy, radius):
    """Fraction of circumference samples with ink within +/- tolerance px radially. `ink`, `cx`,
    `cy`, `radius` are ALL full-res. A real balloon has ink all the way round (~1.0); a circle Hough
    fits across a cluster of letters has ink at only a few scattered points. MUST run on the full-res
    ink mask: at working scale the thin balloon outline averages away above the threshold and every
    real balloon is wrongly rejected (verified 2026-07-17)."""
    height, width = ink.shape[:2]
    supported = 0
    for index in range(CIRCULARITY_SAMPLES):
        theta = 2.0 * math.pi * index / CIRCULARITY_SAMPLES
        cos_t, sin_t = math.cos(theta), math.sin(theta)
        for delta in range(-CIRCULARITY_RADIAL_TOLERANCE, CIRCULARITY_RADIAL_TOLERANCE + 1):
            px = int(round(cx + (radius + delta) * cos_t))
            py = int(round(cy + (radius + delta) * sin_t))
            if 0 <= px < width and 0 <= py < height and ink[py, px]:
                supported += 1
                break
    return supported / CIRCULARITY_SAMPLES


def detect_instrument_circles(cv2, gray, scale, image_width, image_height):
    resized = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    blurred = cv2.medianBlur(resized, 5)
    _, ink_full = cv2.threshold(gray, INK_THRESHOLD, 255, cv2.THRESH_BINARY_INV)
    min_radius = max(5, int(9 * scale))
    max_radius = max(min_radius + 2, int(42 * scale))
    circles = cv2.HoughCircles(
        blurred,
        cv2.HOUGH_GRADIENT,
        dp=1.2,
        minDist=max(12, int(34 * scale)),
        param1=80,
        param2=HOUGH_PARAM2,
        minRadius=min_radius,
        maxRadius=max_radius,
    )
    if circles is None:
        return []
    symbols = []
    for circle in circles[0][:120]:
        sx, sy, sr = circle
        x = sx / scale
        y = sy / scale
        radius = sr / scale
        if radius < 8 or radius > 55:
            continue
        if perimeter_support(ink_full, x, y, radius) < CIRCULARITY_MIN_SUPPORT:
            continue
        box = clamp_box(x - radius, y - radius, radius * 2, radius * 2, image_width, image_height)
        if box["width"] < 12 or box["height"] < 12:
            continue
        symbols.append({
            "type": "instrument_circle",
            "bbox": box,
            "confidence": 62,
        })
    return dedupe_symbols(symbols, 0.45)[:80]


def detect_valve_like_symbols(cv2, gray, scale, image_width, image_height):
    resized = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    _, thresh = cv2.threshold(resized, 235, 255, cv2.THRESH_BINARY_INV)
    contours, _ = cv2.findContours(thresh, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    symbols = []
    for contour in contours:
        area = cv2.contourArea(contour)
        if area < 20 or area > 2200:
            continue
        perimeter = cv2.arcLength(contour, True)
        if perimeter <= 0:
            continue
        approx = cv2.approxPolyDP(contour, 0.05 * perimeter, True)
        if not 3 <= len(approx) <= 6:
            continue
        x, y, width, height = cv2.boundingRect(contour)
        ow = width / scale
        oh = height / scale
        if ow < 12 or oh < 8 or ow > 95 or oh > 95:
            continue
        ratio = ow / max(1, oh)
        if ratio < 0.35 or ratio > 3.2:
            continue
        box = clamp_box(x / scale, y / scale, ow, oh, image_width, image_height)
        symbols.append({
            "type": "valve_or_inline_symbol",
            "bbox": box,
            "confidence": 48,
        })
    return dedupe_symbols(symbols, 0.35)[:80]


def dedupe_symbols(symbols, threshold):
    result = []
    for symbol in symbols:
        if all(iou(symbol["bbox"], existing["bbox"]) < threshold for existing in result):
            result.append(symbol)
    return result


def iou(a, b):
    left = max(a["x"], b["x"])
    top = max(a["y"], b["y"])
    right = min(a["x"] + a["width"], b["x"] + b["width"])
    bottom = min(a["y"] + a["height"], b["y"] + b["height"])
    intersection = max(0, right - left) * max(0, bottom - top)
    if intersection <= 0:
        return 0
    area_a = max(1, a["width"] * a["height"])
    area_b = max(1, b["width"] * b["height"])
    return intersection / max(1, area_a + area_b - intersection)


def main():
    parser = argparse.ArgumentParser(description="Detect lightweight P&ID symbol candidates from a rendered page image.")
    parser.add_argument("--image-path", required=True)
    parser.add_argument("--document-id", required=True)
    parser.add_argument("--page-number", type=int, required=True)
    args = parser.parse_args()

    try:
        import cv2
    except Exception as exc:
        emit({"ok": False, "error": {"code": "OPENCV_MISSING", "message": "Install opencv-python to detect P&ID symbols.", "detail": str(exc)}}, 2)

    image = cv2.imread(args.image_path, cv2.IMREAD_GRAYSCALE)
    if image is None:
        emit({"ok": False, "error": {"code": "IMAGE_READ_FAILED", "message": "Could not read rendered page image."}}, 1)

    image_height, image_width = image.shape[:2]
    max_dim = max(image_width, image_height)
    scale = min(1.0, 1800.0 / max(1, max_dim))
    symbols = [
        *detect_instrument_circles(cv2, image, scale, image_width, image_height),
        *detect_valve_like_symbols(cv2, image, scale, image_width, image_height),
    ]

    for symbol in symbols:
        symbol["documentId"] = args.document_id
        symbol["pageNumber"] = args.page_number
        symbol["id"] = f"sym-{symbol['type']}-{symbol['bbox']['x']}-{symbol['bbox']['y']}"

    emit({"ok": True, "symbols": symbols})


if __name__ == "__main__":
    main()
