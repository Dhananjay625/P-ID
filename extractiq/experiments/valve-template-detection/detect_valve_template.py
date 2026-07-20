"""
No-training TEST of the ISARC-2022 paper's detection TARGET (localize one valve symbol) on our real
page, using multi-scale template matching (NCC) instead of a trained YOLOv2. Standalone; imports only
truth_data from the sibling experiment. Nothing in the pipeline is touched.

WHY THIS AND NOT YOLO: no torch/ultralytics in this environment and CPU-only, so a faithful YOLOv2 is
out of reach here. Template matching has NO learned discrimination -- so it is effectively the paper's
Phase-1 (no adversarial look-alike training) minus even the learning. That makes it the right probe
for the one question we can answer cheaply: is the globe-valve symbol localizable by appearance at all
on OUR marked-up sheet, where the circle detector scored 0/16 valves at IoU>=0.2? If it localizes the
valve but confuses balloons, that empirically reproduces the paper's Phase-1 look-alike failure and
tells us what the YOLO/adversarial step would have to buy.

Target = globe valve (circle-with-X), whose look-alike is the plain instrument balloon (circle) -- the
same visually-similar/functionally-different setup the paper built its case-study around.
"""
import json
import os
import sys

import cv2
import numpy as np
from skimage.feature import peak_local_max

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "multiscale-detection"))
import truth_data as truth  # noqa: E402

HERE = os.path.dirname(__file__)
PAGE = "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"
TEMPLATE_SRC = (3365, 1271, 3403, 1309)   # r2_globe_valve_50, a clean instance
TEMPLATE_MARGIN = 3
SCALES = (0.80, 0.90, 1.00, 1.10, 1.20, 1.30)
NMS_IOU = 0.30
GLOBES = [v for v in truth.VALVES if "globe" in v[0]]


def iou(a, b):
    left, top = max(a["x"], b["x"]), max(a["y"], b["y"])
    right = min(a["x"] + a["width"], b["x"] + b["width"])
    bottom = min(a["y"] + a["height"], b["y"] + b["height"])
    inter = max(0, right - left) * max(0, bottom - top)
    if inter <= 0:
        return 0.0
    return inter / (a["width"] * a["height"] + b["width"] * b["height"] - inter)


def iou_rect(r, box):
    b = box["bbox"]
    return iou({"x": r[0], "y": r[1], "width": r[2] - r[0], "height": r[3] - r[1]}, b)


def detect(ink_page, template, threshold):
    page = ink_page.astype(np.float32)
    H, W = ink_page.shape
    dets = []
    for scale in SCALES:
        t = cv2.resize(template, None, fx=scale, fy=scale, interpolation=cv2.INTER_NEAREST)
        th, tw = t.shape
        if th >= H or tw >= W or th < 8 or tw < 8:
            continue
        res = cv2.matchTemplate(page, t.astype(np.float32), cv2.TM_CCOEFF_NORMED)
        for (py, px) in peak_local_max(res, min_distance=12, threshold_abs=threshold):
            dets.append({"bbox": {"x": int(px), "y": int(py), "width": int(tw), "height": int(th)},
                         "score": float(res[py, px]), "scale": scale})
    dets.sort(key=lambda d: d["score"], reverse=True)
    kept = []
    for d in dets:
        if all(iou(d["bbox"], k["bbox"]) < NMS_IOU for k in kept):
            kept.append(d)
    return kept


def score(dets):
    """Restricted to the two fully-annotated regions so FP classification is reliable."""
    local = [d for d in dets if truth.in_any_region(d)]
    globe_tight = sum(1 for _, *r in GLOBES if max((iou_rect(tuple(r), d) for d in local), default=0) >= 0.2)
    globe_gen = sum(1 for _, *r in GLOBES if any(truth.hits(tuple(r), d) for d in local))
    balloon_conf = sum(1 for _, *r in truth.BALLOONS if any(truth.hits(tuple(r), d) for d in local))
    hits_any = lambda d: any(truth.hits(tuple(r), d) for _, *r in (truth.VALVES + truth.BALLOONS + truth.LINE_LABELS))
    other_fp = sum(1 for d in local if not hits_any(d))
    return {"page_total": len(dets), "in_regions": len(local),
            "globe_recall_tight_iou0.2": f"{globe_tight}/{len(GLOBES)}",
            "globe_recall_generous_centre": f"{globe_gen}/{len(GLOBES)}",
            "balloon_lookalike_confusions": f"{balloon_conf}/{len(truth.BALLOONS)}",
            "other_region_fp": other_fp}


def main():
    gray = cv2.imread(PAGE, cv2.IMREAD_GRAYSCALE)
    _, ink_page = cv2.threshold(gray, 128, 255, cv2.THRESH_BINARY_INV)
    x0, y0, x1, y1 = TEMPLATE_SRC
    m = TEMPLATE_MARGIN
    _, template = cv2.threshold(gray[y0 - m:y1 + m, x0 - m:x1 + m], 128, 255, cv2.THRESH_BINARY_INV)
    cv2.imwrite(os.path.join(HERE, "_template_globe_valve.png"), template)

    report = {"template_source": "r2_globe_valve_50", "template_px": list(template.shape[::-1]),
              "scales": list(SCALES), "thresholds": {}}
    best = None
    for thr in (0.45, 0.50, 0.55, 0.60):
        dets = detect(ink_page, template, thr)
        s = score(dets)
        report["thresholds"][str(thr)] = s
        print(f"thr={thr}: {s}")
        if thr == 0.50:
            best = dets
    json.dump(report, open(os.path.join(HERE, "results.json"), "w"), indent=1)

    # overlay at thr=0.50
    canvas = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    for r in truth.REGIONS:
        cv2.rectangle(canvas, (r[0], r[1]), (r[2], r[3]), (0, 180, 255), 3)
    for _, *r in GLOBES:
        cv2.rectangle(canvas, (r[0], r[1]), (r[2], r[3]), (0, 200, 0), 3)          # green: target globes
    for _, *r in truth.BALLOONS:
        cv2.rectangle(canvas, (r[0], r[1]), (r[2], r[3]), (0, 200, 200), 2)        # yellow: look-alike balloons
    for d in best:
        b = d["bbox"]
        cv2.rectangle(canvas, (b["x"], b["y"]), (b["x"] + b["width"], b["y"] + b["height"]), (255, 0, 0), 2)  # blue: matches
    cv2.imwrite(os.path.join(HERE, "overlay_template_matches.png"), canvas)
    for cname, reg in (("zoom_region1", truth.REGION_1), ("zoom_region2", truth.REGION_2)):
        p = 30
        cv2.imwrite(os.path.join(HERE, f"{cname}.png"),
                    canvas[reg[1] - p:reg[3] + p, reg[0] - p:reg[2] + p])
    print("template px:", template.shape[::-1], "| page matches @0.50:", len(best))


if __name__ == "__main__":
    main()
