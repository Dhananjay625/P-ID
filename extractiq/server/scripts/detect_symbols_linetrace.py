"""
EXPERIMENT — line-topology symbol localization (OSSR-PID idea, Phase 1 falsification test).

NOT part of the live pipeline. Nothing imports this. It exists to be A/B'd against
detect_symbols.py on a single page, and may be deleted wholesale if the experiment fails.

THE IDEA (Paliwal, Sharma, Vig — OSSR-PID, IJCNN 2021, arXiv:2109.03849, sec IV-A/IV-C):
Do not localize by shape ("is this circular?"). Localize by pipe-network topology: trace the
page into contours, walk each contour, classify runs of points as "line" where the local slope
stays continuous, and treat what is NOT absorbed into a line -- gaps, terminations, slope breaks
-- as a candidate symbol region. A symbol is found because it INTERRUPTS A PIPE, not because it
looks round.

THE LOAD-BEARING RULE (read before changing anything here):
    A non-line region becomes a candidate ONLY if it is anchored to a qualifying long straight
    run. Text has curvature everywhere; a naive "not-a-line => candidate" rule would fire on every
    letter in the notes block -- i.e. it would reproduce exactly the false positives this method is
    supposed to reject. "Interrupts a line" is the whole discriminating mechanism. Anchor count is
    therefore recorded per candidate, never assumed.

    anchors == 2 -> spliced inline into a pipe   (the valve case)
    anchors == 1 -> a line terminates here       (the balloon-leader case)
Those are tallied separately: the paper's method is built for the spliced case, and whether it
transfers to offset-leader balloons is an open question this experiment measures rather than
averages away.

POTRACE SUBSTITUTION (deliberate, see the experiment writeup):
The paper vectorizes with potrace. pypotrace is unbuildable here (broken venv shebang + an
effectively unmaintained package on py3.12/arm64), so contours come from OpenCV instead. The
method needs SAMPLED POINTS ALONG A PATH; potrace fits Beziers which would be resampled straight
back into points, so the fit itself buys nothing here. What is genuinely lost is potrace's
despeckling of raster noise, partially recovered via a morphological open. If this detector fails
because contours are noisy or fragmented, that is a CONFOUND of this substitution and must not be
reported as a failure of the method.

Run:
  .venv-ocr/bin/python server/scripts/detect_symbols_linetrace.py \
      --image-path data/renders/<doc>/pages/page-1.png --document-id <doc> --page-number 1
"""
import argparse
import json
import math
import sys

BACKGROUND_THRESHOLD = 128       # ink/paper split; the 100-180 plateau shows ink is well separated
MAX_WORKING_DIMENSION = 1800.0   # mirrors detect_symbols.py:132 so both detectors see one scale


def emit(payload, code=0):
    print(json.dumps(payload))
    sys.exit(code)


def clamp_box(x, y, width, height, image_width, image_height):
    """Same contract as detect_symbols.py:12 so outputs stay diffable."""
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


def binarize(cv2, gray, scale, denoise):
    """MEASURED, not assumed: on DOC-EXAMPLE page 1, a 2x2 MORPH_OPEN collapses 2240 contours to
    247 -- it shatters thin pipe strokes rather than despeckling them. So the potrace-despeckle
    substitute is OFF by default and kept only as an opt-in knob. Likewise the 1800px downscale
    (mirrored from detect_symbols.py:132) costs 7747 -> 2240 contours, because sub-pixel-wide
    lines average into the background. Both are reported as variations, not silently chosen.
    """
    if scale < 1.0:
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    _, thresh = cv2.threshold(gray, BACKGROUND_THRESHOLD, 255, cv2.THRESH_BINARY_INV)
    if denoise:
        import numpy as np
        thresh = cv2.morphologyEx(thresh, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    return thresh


def trace_contours(cv2, binary, stride):
    """Dense contour points (CHAIN_APPROX_NONE), subsampled at a fixed interval.

    RETR_LIST, not RETR_EXTERNAL: a pipe is drawn as an outlined stroke and symbol interiors
    carry the structure we care about. (detect_symbols.py:64 uses RETR_EXTERNAL, which is why
    its valve path structurally cannot see letter counters -- those are internal contours.)
    """
    contours, _ = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    traced = []
    for contour in contours:
        points = contour.reshape(-1, 2)
        if len(points) < stride * 4:
            continue
        traced.append(points[::stride])
    return traced


def angle_between(a, b):
    """Smallest absolute angular difference in degrees, handling wraparound."""
    diff = abs(a - b) % 360.0
    return min(diff, 360.0 - diff)


def perpendicular_deviation(points, start, end):
    """Max perpendicular distance of points[start..end] from the chord joining its endpoints.

    This is what stops a CIRCLE from registering as a line. A traced circle's slope changes
    slowly, so a pure incremental-angle test would happily absorb the whole balloon into one
    "line" run and the method would silently detect nothing. Straightness is checked against the
    chord, not step-to-step.
    """
    x0, y0 = float(points[start][0]), float(points[start][1])
    x1, y1 = float(points[end][0]), float(points[end][1])
    dx, dy = x1 - x0, y1 - y0
    chord = math.hypot(dx, dy)
    if chord < 1e-6:
        return float("inf")
    worst = 0.0
    for index in range(start + 1, end):
        px, py = float(points[index][0]), float(points[index][1])
        distance = abs(dy * px - dx * py + x1 * y0 - y1 * x0) / chord
        worst = max(worst, distance)
    return worst


def step_angles(points):
    angles = []
    for index in range(len(points) - 1):
        dx = float(points[index + 1][0] - points[index][0])
        dy = float(points[index + 1][1] - points[index][1])
        angles.append(math.degrees(math.atan2(dy, dx)) % 360.0)
    return angles


def find_line_runs(points, params):
    """Greedy maximal runs whose slope stays continuous AND which stay straight.

    Returns list of (start_index, end_index) inclusive into `points`.
    """
    angles = step_angles(points)
    if not angles:
        return []
    runs = []
    start = 0
    for index in range(1, len(angles)):
        continuous = angle_between(angles[index], angles[index - 1]) <= params["angle_tol"]
        straight = perpendicular_deviation(points, start, index + 1) <= params["straight_tol"]
        if continuous and straight:
            continue
        if index - start >= params["min_run_samples"]:
            runs.append((start, index))
        start = index
    if len(angles) - start >= params["min_run_samples"]:
        runs.append((start, len(angles)))
    return [run for run in runs if run_length_px(points, run) >= params["min_line_px"]]


def run_length_px(points, run):
    start, end = run
    x0, y0 = float(points[start][0]), float(points[start][1])
    x1, y1 = float(points[end][0]), float(points[end][1])
    return math.hypot(x1 - x0, y1 - y0)


def gaps_from_runs(points, runs, params):
    """Non-line stretches between consecutive line runs on the same contour.

    Each yields (point_slice, anchors). anchors==2 means a line enters and a line leaves --
    the symbol is spliced INLINE (valve). Trailing/leading stretches anchored by exactly one run
    are line TERMINATIONS (balloon-leader case).
    """
    if not runs:
        return []                                   # no anchor => not a candidate. This is the rule.
    gaps = []
    for index in range(len(runs) - 1):
        gap_start = runs[index][1]
        gap_end = runs[index + 1][0]
        if gap_end - gap_start >= params["min_gap_samples"]:
            gaps.append((points[gap_start:gap_end + 1], 2))
    leading = runs[0][0]
    if leading >= params["min_gap_samples"]:
        gaps.append((points[0:leading + 1], 1))
    trailing = len(points) - 1 - runs[-1][1]
    if trailing >= params["min_gap_samples"]:
        gaps.append((points[runs[-1][1]:], 1))
    return gaps


def bbox_of(cv2, gap_points, scale, image_width, image_height):
    xs = [float(p[0]) for p in gap_points]
    ys = [float(p[1]) for p in gap_points]
    x0, x1 = min(xs) / scale, max(xs) / scale
    y0, y1 = min(ys) / scale, max(ys) / scale
    return clamp_box(x0, y0, x1 - x0, y1 - y0, image_width, image_height)


def detect_line_topology_candidates(cv2, gray, scale, image_width, image_height, params):
    binary = binarize(cv2, gray, scale, params["denoise"])
    contours = trace_contours(cv2, binary, params["stride"])
    raw = []
    stats = {"contours": len(contours), "contours_with_lines": 0, "line_runs": 0}
    for points in contours:
        runs = find_line_runs(points, params)
        if runs:
            stats["contours_with_lines"] += 1
            stats["line_runs"] += len(runs)
        for gap_points, anchors in gaps_from_runs(points, runs, params):
            box = bbox_of(cv2, gap_points, scale, image_width, image_height)
            if box["width"] < params["min_box_px"] or box["height"] < params["min_box_px"]:
                continue
            if box["width"] > params["max_box_px"] or box["height"] > params["max_box_px"]:
                continue
            raw.append({
                "type": "line_gap_candidate",
                "bbox": box,
                "anchors": anchors,
                "confidence": 70 if anchors == 2 else 45,
            })
    return merge_overlapping(raw, params["merge_iou"]), stats


def iou(a, b):
    """Same metric as detect_symbols.py:101."""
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


def merge_overlapping(symbols, threshold):
    ordered = sorted(symbols, key=lambda s: (-s["anchors"], -s["confidence"]))
    result = []
    for symbol in ordered:
        if all(iou(symbol["bbox"], kept["bbox"]) < threshold for kept in result):
            result.append(symbol)
    return result


def build_params(args):
    return {
        "stride": args.stride,
        "angle_tol": args.angle_tol,
        "straight_tol": args.straight_tol,
        "min_run_samples": args.min_run_samples,
        "min_line_px": args.min_line_px,
        "min_gap_samples": args.min_gap_samples,
        "min_box_px": args.min_box_px,
        "max_box_px": args.max_box_px,
        "merge_iou": args.merge_iou,
        "denoise": args.denoise,
    }


def main():
    parser = argparse.ArgumentParser(description="EXPERIMENT: line-topology P&ID symbol localization.")
    parser.add_argument("--image-path", required=True)
    parser.add_argument("--document-id", required=True)
    parser.add_argument("--page-number", type=int, required=True)
    parser.add_argument("--stride", type=int, default=3, help="sample every Nth contour point")
    parser.add_argument("--angle-tol", type=float, default=18.0, help="deg of slope change still 'continuous'")
    parser.add_argument("--straight-tol", type=float, default=1.5, help="max perpendicular deviation (px) to stay a line")
    parser.add_argument("--min-run-samples", type=int, default=6, help="min samples to call a run a line")
    parser.add_argument("--min-line-px", type=float, default=25.0, help="min run length to qualify as a pipe anchor")
    parser.add_argument("--min-gap-samples", type=int, default=3, help="min samples in a gap to be a candidate")
    parser.add_argument("--min-box-px", type=float, default=10.0)
    parser.add_argument("--max-box-px", type=float, default=140.0)
    parser.add_argument("--merge-iou", type=float, default=0.35)
    parser.add_argument("--denoise", action="store_true", help="2x2 MORPH_OPEN; measured harmful, opt-in only")
    parser.add_argument("--work-scale", type=float, default=1.0,
                        help="1.0 = full res. 0.4535 reproduces detect_symbols.py's 1800px downscale.")
    parser.add_argument("--emit-stats", action="store_true", help="include tracing diagnostics")
    args = parser.parse_args()

    try:
        import cv2
    except Exception as exc:
        emit({"ok": False, "error": {"code": "OPENCV_MISSING", "message": "Install opencv-python.", "detail": str(exc)}}, 2)

    image = cv2.imread(args.image_path, cv2.IMREAD_GRAYSCALE)
    if image is None:
        emit({"ok": False, "error": {"code": "IMAGE_READ_FAILED", "message": "Could not read rendered page image."}}, 1)

    image_height, image_width = image.shape[:2]
    scale = args.work_scale
    symbols, stats = detect_line_topology_candidates(
        cv2, image, scale, image_width, image_height, build_params(args)
    )

    for symbol in symbols:
        symbol["documentId"] = args.document_id
        symbol["pageNumber"] = args.page_number
        symbol["id"] = f"lt-{symbol['bbox']['x']}-{symbol['bbox']['y']}"

    payload = {"ok": True, "symbols": symbols}
    if args.emit_stats:
        payload["stats"] = {
            **stats,
            "candidates_total": len(symbols),
            "candidates_spliced_2anchor": sum(1 for s in symbols if s["anchors"] == 2),
            "candidates_termination_1anchor": sum(1 for s in symbols if s["anchors"] == 1),
        }
    emit(payload)


if __name__ == "__main__":
    main()
