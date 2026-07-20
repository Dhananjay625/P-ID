"""
STEP A — measure the Hough tune. Standalone; writes tune_sweep.json. Changes no production code.

WHY THIS IS A SWEEP AND NOT AN EDIT:
CHANGELOG.md:205-206 diagnoses a DIRECTION ("raise param2, add a circularity / fill-ratio test"),
not values. There is no diagnosed number to apply. CHANGELOG.md:207-210 is explicit about why:
"Both require tuning and verification against the actual drawing -- you have to SEE which
detections land on real symbols ... Attempting it blind would reintroduce the same
unverifiable-guess failure mode." So the values must come OUT of a measurement, not into it.

THE CIRCULARITY TEST (perimeter support):
Sample K points around the candidate circle's circumference; a point is supported if ink lies
within +/- tol px radially. A real balloon has ink all the way round. A spurious circle fitted
across a cluster of letters -- which is what param2=18 produces in the notes block -- has ink at
only a few scattered perimeter points. Ratio = supported/K.

Chosen over a FILL-ratio (the CHANGELOG offers either): a balloon is HOLLOW (outline + text
inside), so interior fill does not separate it from a text loop, which is also hollow. Perimeter
support does. Stated here rather than silently picked.
"""
import json
import math
import os
import sys

import cv2

sys.path.insert(0, os.path.dirname(__file__))
import truth_data as truth  # noqa: E402

PAGE = "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"
HERE = os.path.dirname(__file__)
OLD_SCALE = 0.4535          # detect_symbols.py:132 for this 3969x2806 page
INK_THRESHOLD = 128         # measured clean ink/paper split on this render
PERIMETER_SAMPLES = 36
RADIAL_TOLERANCE = 2


def clamp_box(x, y, width, height, image_width, image_height):
    left, top = max(0, int(round(x))), max(0, int(round(y)))
    right, bottom = min(image_width, int(round(x + width))), min(image_height, int(round(y + height)))
    return {"x": left, "y": top, "width": max(0, right - left), "height": max(0, bottom - top)}


def iou(a, b):
    left, top = max(a["x"], b["x"]), max(a["y"], b["y"])
    right = min(a["x"] + a["width"], b["x"] + b["width"])
    bottom = min(a["y"] + a["height"], b["y"] + b["height"])
    inter = max(0, right - left) * max(0, bottom - top)
    if inter <= 0:
        return 0
    area_a = max(1, a["width"] * a["height"])
    area_b = max(1, b["width"] * b["height"])
    return inter / max(1, area_a + area_b - inter)


def dedupe(symbols, threshold):
    """Same greedy IoU dedupe as detect_symbols.py:93-98."""
    result = []
    for symbol in symbols:
        if all(iou(symbol["bbox"], existing["bbox"]) < threshold for existing in result):
            result.append(symbol)
    return result


def perimeter_support(ink, sx, sy, sr):
    """Fraction of circumference samples with ink within +/- RADIAL_TOLERANCE px radially.
    `ink`, `sx`, `sy`, `sr` are ALL in FULL-RES page space (see detect_circles).

    MEASURED BUG, NOW FIXED IN detect_circles: this must run on the FULL-RES ink mask, never the
    working-scale one. Verified 2026-07-17: a real balloon (r1_PIT_062) scores 0.944 at full res but
    only 0.444 at scale 0.4535, because INTER_AREA averages the thin balloon outline into grey above
    the 128 threshold -- the outline is simply absent from the downscaled mask, so a working-scale
    test measures circularity against an image with no circles in it and rejects every real balloon.
    An earlier revision of this file computed `ink` from the resized image and passed working-scale
    coords; that run is preserved as tune_sweep_workingscale_buggy.json and its circularity>0 rows
    are discarded. Same thin-line-destruction failure the line-topology experiment hit
    (symbol_localization_experiment.md, "Two measured mistakes").
    """
    height, width = ink.shape[:2]
    supported = 0
    for index in range(PERIMETER_SAMPLES):
        theta = 2.0 * math.pi * index / PERIMETER_SAMPLES
        cos_t, sin_t = math.cos(theta), math.sin(theta)
        for delta in range(-RADIAL_TOLERANCE, RADIAL_TOLERANCE + 1):
            px = int(round(sx + (sr + delta) * cos_t))
            py = int(round(sy + (sr + delta) * sin_t))
            if 0 <= px < width and 0 <= py < height and ink[py, px]:
                supported += 1
                break
    return supported / PERIMETER_SAMPLES


def detect_circles(gray, scale, width, height, param2, circ_threshold, uncapped=True):
    """detect_symbols.py:25-58 verbatim except: param2 is a parameter, an optional perimeter-support
    gate is applied, and the [:120]/[:80] caps are lifted so the true firing rate is visible."""
    resized = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    blurred = cv2.medianBlur(resized, 5)
    # Circularity is tested on the FULL-RES ink mask (see perimeter_support): the thin balloon
    # outline survives here but is averaged away at working scale.
    _, ink_full = cv2.threshold(gray, INK_THRESHOLD, 255, cv2.THRESH_BINARY_INV)
    min_radius = max(5, int(9 * scale))
    max_radius = max(min_radius + 2, int(42 * scale))
    circles = cv2.HoughCircles(
        blurred, cv2.HOUGH_GRADIENT, dp=1.2, minDist=max(12, int(34 * scale)),
        param1=80, param2=param2, minRadius=min_radius, maxRadius=max_radius,
    )
    if circles is None:
        return [], 0
    raw_total = len(circles[0])
    pool = circles[0] if uncapped else circles[0][:120]
    symbols = []
    for sx, sy, sr in pool:
        x, y, radius = sx / scale, sy / scale, sr / scale
        support = perimeter_support(ink_full, x, y, radius) if circ_threshold > 0 else 1.0
        if support < circ_threshold:
            continue
        if radius < 8 or radius > 55:
            continue
        box = clamp_box(x - radius, y - radius, radius * 2, radius * 2, width, height)
        if box["width"] < 12 or box["height"] < 12:
            continue
        symbols.append({"type": "instrument_circle", "bbox": box, "confidence": 62,
                        "support": round(float(support), 3)})
    return dedupe(symbols, 0.45), raw_total


def main():
    gray = cv2.imread(PAGE, cv2.IMREAD_GRAYSCALE)
    height, width = gray.shape[:2]

    rows = []
    for param2 in (18, 22, 26, 30, 34, 38, 42):
        for circ in (0.0, 0.5, 0.6, 0.7, 0.8):
            boxes, raw = detect_circles(gray, OLD_SCALE, width, height, param2, circ)
            local = [b for b in boxes if truth.in_any_region(b)]
            balloons, b_detail = truth.count_hits(local, truth.BALLOONS)
            valves, _ = truth.count_hits(local, truth.VALVES)
            labels, _ = truth.count_hits(local, truth.LINE_LABELS)
            fp = truth.count_in_fp_zones(boxes)
            rows.append({
                "param2": param2, "circularity": circ,
                "raw_hough": raw, "total": len(boxes),
                "fp_zone_total": sum(fp.values()), "fp_by_zone": fp,
                "balloons": balloons, "balloons_of": len(truth.BALLOONS),
                "valves": valves, "valves_of": len(truth.VALVES),
                "line_label_fp": labels, "line_label_of": len(truth.LINE_LABELS),
                "balloon_detail": b_detail,
            })
            print(f"param2={param2:3d} circ={circ:.1f}  raw={raw:4d} kept={len(boxes):4d}  "
                  f"FPzones={sum(fp.values()):3d}  balloons={balloons}/{len(truth.BALLOONS)}  "
                  f"valves={valves:2d}/{len(truth.VALVES)}  labelFP={labels}/{len(truth.LINE_LABELS)}")

    with open(os.path.join(HERE, "tune_sweep.json"), "w") as handle:
        json.dump({"page": PAGE, "scale": OLD_SCALE, "rows": rows}, handle, indent=1)


if __name__ == "__main__":
    main()
