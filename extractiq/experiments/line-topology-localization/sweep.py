"""
EXPERIMENT harness — A/B raw candidate counts, old (Hough/shape) vs new (line-topology).

Standalone. Imports the two detector scripts as modules; mutates neither. Writes counts.json.

WHY THE OLD DETECTOR IS RUN TWICE:
detect_symbols.py is hard-capped -- circles[0][:120] (detect_symbols.py:43) then
dedupe_symbols(...)[:80] (:58, :90), so it can never emit more than 160 symbols. But the
over-firing this experiment is about was measured UNCAPPED (CHANGELOG.md:186-190: raw HoughCircles
output of 552/376/548/776/2/1050 per page). Comparing a new uncapped detector against the old
detector's truncated output would flatter the new one by construction. So both are reported:
  as_shipped -> what the pipeline actually sees today (post-cap)
  uncapped   -> the detector's true firing rate, comparable to the new detector's raw output
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "server", "scripts"))

import cv2  # noqa: E402
import detect_symbols as old  # noqa: E402
import detect_symbols_linetrace as new  # noqa: E402

PAGE = "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"
DOC_ID = "doc-1784027324373-w7og0evs"
OUT = os.path.dirname(__file__)
OLD_SCALE = 0.4535  # what detect_symbols.py:132 computes for this 3969x2806 page


def hough_uncapped(gray, scale, width, height):
    """detect_symbols.py:25-58 with the [:120] and [:80] caps removed, nothing else changed."""
    resized = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    blurred = cv2.medianBlur(resized, 5)
    min_radius = max(5, int(9 * scale))
    max_radius = max(min_radius + 2, int(42 * scale))
    circles = cv2.HoughCircles(
        blurred, cv2.HOUGH_GRADIENT, dp=1.2, minDist=max(12, int(34 * scale)),
        param1=80, param2=18, minRadius=min_radius, maxRadius=max_radius,
    )
    if circles is None:
        return [], 0
    raw_total = len(circles[0])
    symbols = []
    for sx, sy, sr in circles[0]:                      # NO [:120]
        x, y, radius = sx / scale, sy / scale, sr / scale
        if radius < 8 or radius > 55:
            continue
        box = old.clamp_box(x - radius, y - radius, radius * 2, radius * 2, width, height)
        if box["width"] < 12 or box["height"] < 12:
            continue
        symbols.append({"type": "instrument_circle", "bbox": box, "confidence": 62})
    return old.dedupe_symbols(symbols, 0.45), raw_total   # NO [:80]


def valves_uncapped(gray, scale, width, height):
    """detect_symbols.py:61-90 with the [:80] cap removed, nothing else changed."""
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
        x, y, w, h = cv2.boundingRect(contour)
        ow, oh = w / scale, h / scale
        if ow < 12 or oh < 8 or ow > 95 or oh > 95:
            continue
        ratio = ow / max(1, oh)
        if ratio < 0.35 or ratio > 3.2:
            continue
        symbols.append({
            "type": "valve_or_inline_symbol",
            "bbox": old.clamp_box(x / scale, y / scale, ow, oh, width, height),
            "confidence": 48,
        })
    return old.dedupe_symbols(symbols, 0.35), len(contours)   # NO [:80]


VARIANTS = {
    # name: params overriding detect_symbols_linetrace defaults
    "A_fullres_default": {"work_scale": 1.0, "angle_tol": 18.0, "min_line_px": 25.0},
    "B_fullres_strict":  {"work_scale": 1.0, "angle_tol": 10.0, "min_line_px": 40.0},
    "C_fullres_loose":   {"work_scale": 1.0, "angle_tol": 28.0, "min_line_px": 15.0},
    "D_downscaled":      {"work_scale": OLD_SCALE, "angle_tol": 18.0, "min_line_px": 25.0},
}

BASE = {
    "stride": 3, "angle_tol": 18.0, "straight_tol": 1.5, "min_run_samples": 6,
    "min_line_px": 25.0, "min_gap_samples": 3, "min_box_px": 10.0,
    "max_box_px": 140.0, "merge_iou": 0.35, "denoise": False, "work_scale": 1.0,
}


def main():
    gray = cv2.imread(PAGE, cv2.IMREAD_GRAYSCALE)
    height, width = gray.shape[:2]
    results = {"page": PAGE, "page_size": [width, height], "old": {}, "new": {}}

    circles_shipped = old.detect_instrument_circles(cv2, gray, OLD_SCALE, width, height)
    valves_shipped = old.detect_valve_like_symbols(cv2, gray, OLD_SCALE, width, height)
    circles_raw, hough_raw_total = hough_uncapped(gray, OLD_SCALE, width, height)
    valves_raw, contour_total = valves_uncapped(gray, OLD_SCALE, width, height)

    results["old"] = {
        "as_shipped": {
            "instrument_circle": len(circles_shipped),
            "valve_or_inline_symbol": len(valves_shipped),
            "total": len(circles_shipped) + len(valves_shipped),
        },
        "uncapped": {
            "hough_raw_circles_before_filters": hough_raw_total,
            "instrument_circle": len(circles_raw),
            "valve_contours_considered": contour_total,
            "valve_or_inline_symbol": len(valves_raw),
            "total": len(circles_raw) + len(valves_raw),
        },
        "boxes_shipped": circles_shipped + valves_shipped,
        "boxes_uncapped": circles_raw + valves_raw,
    }

    for name, overrides in VARIANTS.items():
        params = {**BASE, **overrides}
        symbols, stats = new.detect_line_topology_candidates(
            cv2, gray, params["work_scale"], width, height, params
        )
        results["new"][name] = {
            "params": {k: params[k] for k in ("work_scale", "angle_tol", "min_line_px", "stride", "straight_tol")},
            "stats": stats,
            "total": len(symbols),
            "spliced_2anchor": sum(1 for s in symbols if s["anchors"] == 2),
            "termination_1anchor": sum(1 for s in symbols if s["anchors"] == 1),
            "boxes": symbols,
        }
        print(f"{name:22s} total={len(symbols):5d}  "
              f"2anchor={results['new'][name]['spliced_2anchor']:4d}  "
              f"1anchor={results['new'][name]['termination_1anchor']:4d}  "
              f"contours={stats['contours']}")

    with open(os.path.join(OUT, "counts.json"), "w") as handle:
        json.dump(results, handle, indent=1)

    print()
    print("OLD as-shipped :", results["old"]["as_shipped"])
    print("OLD uncapped   :", {k: v for k, v in results["old"]["uncapped"].items()})


if __name__ == "__main__":
    main()
