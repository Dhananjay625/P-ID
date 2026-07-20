"""
STEP B analysis + overlay. Standalone; reads the two detector outputs and truth_data, writes the
A/B overlay, zoom crops for eyeball checks, and metrics.json. Imports nothing from the pipeline.

Every number here is read off the ACTUAL detector JSON against the hand annotation -- none estimated.
"hit" is truth_data.hits (centre-in-either-rect), the same generous localization test the prior
line-topology experiment used. Colours on the overlay: baseline=RED, multi-scale-merged=BLUE,
truth symbols=GREEN, false-positive zones=MAGENTA rectangles.
"""
import json
import os
import sys

import cv2

sys.path.insert(0, os.path.dirname(__file__))
import truth_data as truth  # noqa: E402

HERE = os.path.dirname(__file__)
PAGE = "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"
BASELINE = os.path.join(HERE, "baseline_symbols.json")
MULTISCALE = os.path.join(HERE, "multiscale_symbols.json")


def load(path):
    return json.load(open(path))["symbols"]


def per_symbol(boxes, truth_list):
    """{name: n_boxes_hitting_it} for one truth list."""
    out = {}
    for label, *rect in truth_list:
        out[label] = sum(1 for b in boxes if truth.hits(tuple(rect), b))
    return out


def summarize(boxes):
    bal = per_symbol(boxes, truth.BALLOONS)
    val = per_symbol(boxes, truth.VALVES)
    lab = per_symbol(boxes, truth.LINE_LABELS)
    fp = truth.count_in_fp_zones(boxes)
    return {
        "total": len(boxes),
        "balloons_found": sum(1 for v in bal.values() if v > 0),
        "balloons_of": len(truth.BALLOONS),
        "valves_found": sum(1 for v in val.values() if v > 0),
        "valves_of": len(truth.VALVES),
        "line_label_fp": sum(1 for v in lab.values() if v > 0),
        "fp_zone_total": sum(fp.values()),
        "fp_by_zone": fp,
        "balloon_detail": bal,
        "valve_detail": val,
    }


def draw_rect(canvas, rect, colour, thickness):
    x0, y0, x1, y1 = [int(round(v)) for v in rect]
    cv2.rectangle(canvas, (x0, y0), (x1, y1), colour, thickness)


def main():
    base = load(BASELINE)
    multi = load(MULTISCALE)
    b_sum = summarize(base)
    m_sum = summarize(multi)

    # Multi-scale-only true positives: truth symbols hit by multi-scale but NOT by baseline.
    ms_only_tp = []
    double_counted = []
    for group_name, tlist in (("balloon", truth.BALLOONS), ("valve", truth.VALVES)):
        for label, *rect in tlist:
            r = tuple(rect)
            b_hit = sum(1 for x in base if truth.hits(r, x))
            m_hit = sum(1 for x in multi if truth.hits(r, x))
            if m_hit > 0 and b_hit == 0:
                ms_only_tp.append({"symbol": label, "group": group_name, "multi_boxes": m_hit})
            if m_hit > 1:
                double_counted.append({"symbol": label, "group": group_name, "multi_boxes": m_hit})

    # Multi-scale detections that do NOT overlap any baseline detection (the genuinely NEW boxes).
    def overlaps_any(box, pool):
        return any(truth.hits(truth.as_rect(p), box) for p in pool)

    new_boxes = [m for m in multi if not overlaps_any(m, base)]
    new_in_fp = truth.count_in_fp_zones(new_boxes)
    new_hits_truth = 0
    for m in new_boxes:
        if any(truth.hits((x0, y0, x1, y1), m)
               for _, x0, y0, x1, y1 in (truth.BALLOONS + truth.VALVES)):
            new_hits_truth += 1
    new_in_regions = sum(1 for m in new_boxes if truth.in_any_region(m))

    metrics = {
        "baseline": b_sum,
        "multiscale": m_sum,
        "raw_count_baseline": len(base),
        "raw_count_multiscale": len(multi),
        "multiscale_only_true_positives": ms_only_tp,
        "double_counted_truth_symbols": double_counted,
        "new_boxes_not_in_baseline": len(new_boxes),
        "new_boxes_hitting_a_truth_symbol": new_hits_truth,
        "new_boxes_in_fp_zones": {"total": sum(new_in_fp.values()), "by_zone": new_in_fp},
        "new_boxes_inside_truth_regions": new_in_regions,
    }
    json.dump(metrics, open(os.path.join(HERE, "metrics.json"), "w"), indent=1)

    # ---- overlay ----
    canvas = cv2.cvtColor(cv2.imread(PAGE, cv2.IMREAD_GRAYSCALE), cv2.COLOR_GRAY2BGR)
    for name, rect in truth.FP_ZONES.items():
        draw_rect(canvas, rect, (255, 0, 255), 3)          # magenta zones
    for r in truth.REGIONS:
        draw_rect(canvas, r, (0, 180, 255), 3)             # orange truth-region boxes
    for b in base:
        draw_rect(canvas, truth.as_rect(b), (0, 0, 255), 3)    # red baseline
    for m in multi:
        draw_rect(canvas, truth.as_rect(m), (255, 0, 0), 2)    # blue multi-scale
    for label, *rect in (truth.BALLOONS + truth.VALVES):
        draw_rect(canvas, tuple(rect), (0, 200, 0), 3)         # green truth symbols
    cv2.imwrite(os.path.join(HERE, "overlay_baseline_vs_multiscale.png"), canvas)

    # zoom crops for eyeball verification
    crops = {
        "zoom_region1": truth.REGION_1,
        "zoom_region2": truth.REGION_2,
        "zoom_notes_block": truth.FP_ZONES["notes_block"],
        "zoom_approval_revision": truth.FP_ZONES["approval_revision"],
    }
    for cname, (x0, y0, x1, y1) in crops.items():
        pad = 30
        sub = canvas[max(0, y0 - pad):y1 + pad, max(0, x0 - pad):x1 + pad]
        cv2.imwrite(os.path.join(HERE, f"{cname}.png"), sub)

    print(f"baseline total={len(base)}  multiscale total={len(multi)}")
    print(f"balloons  base {b_sum['balloons_found']}/{b_sum['balloons_of']}"
          f"  multi {m_sum['balloons_found']}/{m_sum['balloons_of']}")
    print(f"valves    base {b_sum['valves_found']}/{b_sum['valves_of']}"
          f"  multi {m_sum['valves_found']}/{m_sum['valves_of']}")
    print(f"FP zones  base {b_sum['fp_zone_total']}  multi {m_sum['fp_zone_total']}")
    print(f"line-label FP  base {b_sum['line_label_fp']}  multi {m_sum['line_label_fp']}")
    print(f"multiscale-only TPs: {len(ms_only_tp)} -> {ms_only_tp}")
    print(f"double-counted truth symbols: {len(double_counted)} -> {double_counted}")
    print(f"new boxes not in baseline: {len(new_boxes)} | hitting a truth symbol: {new_hits_truth} "
          f"| inside truth regions: {new_in_regions} | in FP zones: {sum(new_in_fp.values())} {new_in_fp}")


if __name__ == "__main__":
    main()
