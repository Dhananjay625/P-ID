"""
EXPERIMENT — per-symbol hit check on a hand-annotated truth region.

WHY A REGION AND NOT THE PAGE:
The brief asks how many candidates land on TRUE valve vs TRUE balloon locations, counted from the
actual overlay rather than estimated. There is no symbol-level ground truth in this repo -- the
manager's register (scripts/scoreGroundTruth.mjs) is a TAG list with no coordinates, and the
answer-key boundary forbids the pipeline reading it anyway. So truth here means hand-annotation,
which is only trustworthy if every symbol is read off the page at magnification. That is done for
ONE dense region rather than 3969x2806 px of drawing. The region is published so the annotation
can be re-checked; the sample is small and is reported as a sample, not extrapolated to the page.

Truth read off _truth_grid.png (region x[3050,3650] y[480,900] at 2.2x with a 50px coord grid).
Only FULLY VISIBLE symbols are listed; the bottom row is clipped by the crop and is excluded.
"""
import json
import os

HERE = os.path.dirname(__file__)

# (name, x0, y0, x1, y1) in full-res page px.
VALVES = [
    ("reducer_50x25_left",    3200, 521, 3229, 539),   # single triangle, spliced into header
    ("gate_valve_bowtie",     3243, 521, 3284, 541),   # bowtie + stem dot
    ("reducer_50x25_right",   3305, 521, 3334, 539),
    ("globe_valve_50",        3366, 514, 3402, 546),   # circle-with-X on the header
    ("globe_valve_20_left",   3130, 560, 3170, 596),   # circle-with-X on vertical branch
    ("globe_valve_20_right",  3325, 560, 3365, 596),
    ("spectacle_blind",       3421, 842, 3466, 871),   # square-with-X on vertical line
]

BALLOONS = [
    ("PDIC_062", 3411, 679, 3480, 744),   # circle-in-square, dashed leader
    ("PIT_062",  3411, 753, 3477, 818),   # circle, dashed leader
    ("PV_062",   3157, 773, 3223, 837),   # circle, thin leader down-left
]

# Rounded-rectangle LINE LABELS (360.1.RB.xxx). Not symbols. Any detection here is a false
# positive, and it sits in the DRAWING AREA -- outside the notes/stamp zones -- so overlay.py's
# zone tally cannot see it. Counted separately for exactly that reason.
LINE_LABELS = [
    ("RB_570", 3113, 612, 3228, 634),
    ("RB_569", 3288, 612, 3403, 634),
    ("RB_451", 3113, 665, 3228, 687),
    ("RB_453", 3283, 825, 3398, 847),
]

REGION = (3050, 480, 3650, 900)


def as_rect(box):
    b = box["bbox"]
    return (b["x"], b["y"], b["x"] + b["width"], b["y"] + b["height"])


def centre(rect):
    return ((rect[0] + rect[2]) / 2.0, (rect[1] + rect[3]) / 2.0)


def contains(rect, point):
    return rect[0] <= point[0] <= rect[2] and rect[1] <= point[1] <= rect[3]


def hits(truth_rect, box):
    """'On/near': either centre lands inside the other's rect. Deliberately generous -- a
    localizer that brackets a symbol loosely still LOCALIZED it, and this experiment is about
    localization, not box-tightness."""
    box_rect = as_rect(box)
    return contains(truth_rect, centre(box_rect)) or contains(box_rect, centre(truth_rect))


def in_region(box):
    x0, y0, x1, y1 = REGION
    cx, cy = centre(as_rect(box))
    return x0 <= cx <= x1 and y0 <= cy <= y1


def evaluate(name, boxes, truth):
    detail = {}
    for label, *rect in truth:
        matched = [b for b in boxes if hits(tuple(rect), b)]
        detail[label] = {
            "hit": len(matched) > 0,
            "n_boxes": len(matched),
            "anchors": sorted({b.get("anchors") for b in matched if "anchors" in b}),
        }
    found = sum(1 for v in detail.values() if v["hit"])
    return {"detector": name, "found": found, "of": len(truth), "detail": detail}


def main():
    with open(os.path.join(HERE, "counts.json")) as handle:
        data = json.load(handle)

    detectors = {
        "old_uncapped": data["old"]["boxes_uncapped"],
        "old_as_shipped": data["old"]["boxes_shipped"],
    }
    for variant, payload in data["new"].items():
        detectors[f"new_{variant}"] = payload["boxes"]

    report = {"region_px": REGION, "results": {}}
    for name, boxes in detectors.items():
        local = [b for b in boxes if in_region(b)]
        report["results"][name] = {
            "boxes_in_region": len(local),
            "valves": evaluate(name, local, VALVES),
            "balloons": evaluate(name, local, BALLOONS),
            "line_label_false_positives": evaluate(name, local, LINE_LABELS),
        }

    with open(os.path.join(HERE, "truth_check.json"), "w") as handle:
        json.dump(report, handle, indent=1)

    header = f"{'detector':24s} {'boxes':>6s} {'valves':>9s} {'balloons':>9s} {'labelFP':>8s}"
    print(header)
    print("-" * len(header))
    for name, res in report["results"].items():
        print(f"{name:24s} {res['boxes_in_region']:6d} "
              f"{res['valves']['found']:4d}/{res['valves']['of']:<4d} "
              f"{res['balloons']['found']:4d}/{res['balloons']['of']:<4d} "
              f"{res['line_label_false_positives']['found']:3d}/{res['line_label_false_positives']['of']:<4d}")

    print("\nper-symbol detail (new_A_fullres_default):")
    for group in ("valves", "balloons"):
        for label, info in report["results"]["new_A_fullres_default"][group]["detail"].items():
            print(f"  {group[:6]:6s} {label:22s} hit={str(info['hit']):5s} n={info['n_boxes']} anchors={info['anchors']}")


if __name__ == "__main__":
    main()
