"""
Reusable IoU precision/recall scorer for symbol detectors, vs the hand annotation in truth_data.py.

WHY THIS EXISTS. analyze_and_overlay.py scores with truth_data.hits() -- a GENEROUS centre-in-
either-rect test that measures localization, not box tightness. It answers "did a box land on the
symbol?" not "is the box the right size and place?". A trained detector must be judged on the
tighter question too, or a detector that paints one giant box over a whole region scores as well as
one that boxes each symbol. This adds true IoU-based matching on top of the SAME truth data.

WHAT IT REPORTS, per symbol group (balloons / valves / line-labels):
  - recall & precision under GREEDY ONE-TO-ONE IoU matching at IoU>=0.2 (loose) and IoU>=0.5 (tight).
    One-to-one is the honest rule: one detection cannot satisfy two truth symbols, and two
    detections on one symbol count as one TP + one FP, never two TPs.
  - the legacy centre-hit recall (truth_data.hits) as a REFERENCE column, so numbers stay
    comparable to the historical 8/8 balloon, 5/16 valve figures in metrics.json / CHANGELOG.
Precision is computed IN-REGION only: the truth annotates REGION_1 and REGION_2 exhaustively, so a
detection whose centre is inside a region and matches no truth symbol is a real false positive,
whereas a detection elsewhere on the page is simply unannotated and cannot be judged. FP-zone hits
(notes/title/border) are reported separately as an absolute junk-detection signal.

Standalone: imports only truth_data + stdlib. Reads nothing client-derived. Never imported by server/.

Usage:
  .venv-ocr/bin/python experiments/multiscale-detection/score_iou.py [detector_symbols.json] [--json]
  (default path: multiscale_symbols.json next to this file)
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import truth_data as truth  # noqa: E402

HERE = os.path.dirname(__file__)
DEFAULT_DETECTIONS = os.path.join(HERE, "multiscale_symbols.json")
LOOSE_IOU = 0.2
TIGHT_IOU = 0.5

GROUPS = (
    ("balloons", truth.BALLOONS),
    ("valves", truth.VALVES),
    ("line_labels", truth.LINE_LABELS),
)


def iou(a, b):
    """IoU of two (x0, y0, x1, y1) rects. 0 when disjoint or either has no area."""
    ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
    ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = ix1 - ix0, iy1 - iy0
    if iw <= 0 or ih <= 0:
        return 0.0
    inter = iw * ih
    area_a = (a[2] - a[0]) * (a[3] - a[1])
    area_b = (b[2] - b[0]) * (b[3] - b[1])
    union = area_a + area_b - inter
    return inter / union if union > 0 else 0.0


def greedy_match(truth_list, boxes, threshold):
    """One-to-one assignment: highest-IoU pairs first, each truth and each box used at most once.
    Returns (matched_truth_labels:set, matched_box_ids:set) for pairs with IoU>=threshold."""
    pairs = []
    for label, *rect in truth_list:
        trect = tuple(rect)
        for idx, box in enumerate(boxes):
            score = iou(trect, truth.as_rect(box))
            if score >= threshold:
                pairs.append((score, label, idx))
    pairs.sort(reverse=True)
    used_truth, used_box = set(), set()
    for _score, label, idx in pairs:
        if label in used_truth or idx in used_box:
            continue
        used_truth.add(label)
        used_box.add(idx)
    return used_truth, used_box


def centre_hit_recall(truth_list, boxes):
    """Legacy reference: a truth symbol is 'found' if any box passes truth_data.hits (generous)."""
    return sum(1 for _label, *rect in truth_list
               if any(truth.hits(tuple(rect), b) for b in boxes))


def in_region_boxes(boxes):
    return [b for b in boxes if truth.in_any_region(b)]


def score(boxes):
    region_boxes = in_region_boxes(boxes)
    result = {
        "total_detections": len(boxes),
        "in_region_detections": len(region_boxes),
        "fp_zone_total": sum(truth.count_in_fp_zones(boxes).values()),
        "fp_by_zone": truth.count_in_fp_zones(boxes),
        "thresholds": {},
    }
    for tag, thr in (("iou_0.2", LOOSE_IOU), ("iou_0.5", TIGHT_IOU)):
        per_group = {}
        matched_box_ids = set()  # region-box indices matched to ANY truth group, for in-region precision
        # Recompute box-index space over region_boxes so precision uses only judgeable boxes.
        for name, tlist in GROUPS:
            found_truth, found_boxes = greedy_match(tlist, region_boxes, thr)
            per_group[name] = {
                "recall_found": len(found_truth),
                "recall_of": len(tlist),
                "recall": round(len(found_truth) / len(tlist), 3) if tlist else 0.0,
            }
            matched_box_ids |= found_boxes
        tp = len(matched_box_ids)
        denom = len(region_boxes)
        per_group["in_region_precision"] = {
            "tp": tp,
            "in_region_detections": denom,
            "precision": round(tp / denom, 3) if denom else 0.0,
        }
        result["thresholds"][tag] = per_group
    result["centre_hit_reference"] = {
        name: {"found": centre_hit_recall(tlist, boxes), "of": len(tlist)}
        for name, tlist in GROUPS
    }
    return result


def print_report(label, s):
    print(f"IOU SCORE: {label}")
    print(f"  detections: {s['total_detections']} total, {s['in_region_detections']} in annotated regions")
    print(f"  FP-zone junk detections: {s['fp_zone_total']}  {dict((k, v) for k, v in s['fp_by_zone'].items() if v)}")
    for tag in ("iou_0.2", "iou_0.5"):
        g = s["thresholds"][tag]
        p = g["in_region_precision"]
        print(f"  {tag}:")
        for name, _ in GROUPS:
            row = g[name]
            print(f"    {name:12} recall {row['recall']:.3f} ({row['recall_found']}/{row['recall_of']})")
        print(f"    {'precision':12} {p['precision']:.3f} ({p['tp']}/{p['in_region_detections']} in-region boxes hit a truth symbol)")
    ref = s["centre_hit_reference"]
    print("  centre-hit reference (legacy, generous -- for comparison to historical numbers):")
    for name, _ in GROUPS:
        print(f"    {name:12} {ref[name]['found']}/{ref[name]['of']}")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    path = args[0] if args else DEFAULT_DETECTIONS
    boxes = json.load(open(path))["symbols"]
    s = score(boxes)
    if "--json" in sys.argv:
        print(json.dumps(s, indent=1))
    else:
        print_report(os.path.basename(path), s)


if __name__ == "__main__":
    main()
