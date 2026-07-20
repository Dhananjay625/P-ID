"""
EXPERIMENT — draw both detectors' raw candidate boxes on the page, and tally by zone.

Standalone; reads counts.json from sweep.py. Writes overlay PNGs + zone_tally.json.

HOW THE TALLY IS HONEST:
The zone rectangles below were read off the actual page render by eye (see _page_overview.png
and the _zoom_* crops) and are re-checked against the drawn overlay. Assignment of a box to a
zone is then EXACT (geometric containment of the box centre), not eyeballed across 171 boxes.
The by-eye step is where the zones ARE; the counting step is arithmetic. Zones are reported with
their pixel rects so anyone can re-check them against the image.
"""
import json
import os

import cv2

HERE = os.path.dirname(__file__)
PAGE = "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"

# Known false-positive zones, full-res px (x0, y0, x1, y1), verified against _page_overview.png
# and the _zoom_* crops. These are the zones named in the experiment brief.
FP_ZONES = {
    "notes_block":        (140, 2030, 1400, 2500),   # numbered NOTES prose, bottom-left
    "approval_revision":  (780, 2480, 3960, 2740),   # approval stamp + revision table, bottom
    "border_numerals_top":    (0, 0, 3969, 60),      # sheet grid labels 1..12
    "border_numerals_bottom": (0, 2750, 3969, 2806),
    "border_letters_left":    (0, 0, 60, 2806),      # sheet grid labels A..H
    "border_letters_right":   (3910, 0, 3969, 2806),
    "title_block_right":  (3400, 2480, 3969, 2806),  # drawing number / scale block
}

# Redaction blocks: solid black rectangles introduced by the REDACTION of this document, not
# by the drawing. Reported separately -- they are an artefact of this render, and counting them
# as either a win or a loss for either detector would be dishonest.
REDACTION_ZONES = {
    "redaction_mid":    (1860, 1845, 2540, 2385),
    "redaction_title":  (1430, 2490, 2320, 2660),
    "redaction_bottom": (800, 2630, 1330, 2700),
}

COLOR_OLD = (0, 0, 255)     # BGR red
COLOR_NEW_2 = (255, 0, 0)   # BGR blue  - spliced, 2 anchors
COLOR_NEW_1 = (0, 200, 255) # BGR amber - termination, 1 anchor
COLOR_ZONE = (200, 0, 200)  # BGR magenta


def centre(box):
    return (box["x"] + box["width"] / 2.0, box["y"] + box["height"] / 2.0)


def in_zone(box, rect):
    cx, cy = centre(box)
    x0, y0, x1, y1 = rect
    return x0 <= cx <= x1 and y0 <= cy <= y1


def tally(boxes, zones):
    counts = {name: 0 for name in zones}
    for box in boxes:
        for name, rect in zones.items():
            if in_zone(box["bbox"], rect):
                counts[name] += 1
                break
    return counts


def draw(image, boxes, color, thickness=3):
    for box in boxes:
        b = box["bbox"]
        cv2.rectangle(image, (b["x"], b["y"]), (b["x"] + b["width"], b["y"] + b["height"]), color, thickness)


def draw_zones(image):
    for name, (x0, y0, x1, y1) in {**FP_ZONES, **REDACTION_ZONES}.items():
        cv2.rectangle(image, (x0, y0), (x1, y1), COLOR_ZONE, 4)
        cv2.putText(image, name, (x0 + 6, y0 + 34), cv2.FONT_HERSHEY_SIMPLEX, 1.1, COLOR_ZONE, 3)


def main():
    with open(os.path.join(HERE, "counts.json")) as handle:
        data = json.load(handle)

    old_boxes = data["old"]["boxes_uncapped"]
    new_boxes = data["new"]["A_fullres_default"]["boxes"]
    new_2 = [b for b in new_boxes if b["anchors"] == 2]
    new_1 = [b for b in new_boxes if b["anchors"] == 1]

    base = cv2.imread(PAGE)

    old_img = base.copy()
    draw(old_img, old_boxes, COLOR_OLD)
    draw_zones(old_img)
    cv2.putText(old_img, f"OLD detect_symbols.py UNCAPPED - {len(old_boxes)} candidates",
                (60, 120), cv2.FONT_HERSHEY_SIMPLEX, 2.2, COLOR_OLD, 5)

    new_img = base.copy()
    draw(new_img, new_1, COLOR_NEW_1)
    draw(new_img, new_2, COLOR_NEW_2)
    draw_zones(new_img)
    cv2.putText(new_img, f"NEW line-topology - {len(new_boxes)} ({len(new_2)} spliced / {len(new_1)} termination)",
                (60, 120), cv2.FONT_HERSHEY_SIMPLEX, 2.2, COLOR_NEW_2, 5)

    combined = cv2.hconcat([old_img, new_img])
    cv2.imwrite(os.path.join(HERE, "overlay_side_by_side.png"),
                cv2.resize(combined, None, fx=0.34, fy=0.34, interpolation=cv2.INTER_AREA))

    both = base.copy()
    draw(both, old_boxes, COLOR_OLD, 2)
    draw(both, new_1, COLOR_NEW_1, 2)
    draw(both, new_2, COLOR_NEW_2, 2)
    cv2.imwrite(os.path.join(HERE, "overlay_combined.png"), both)

    for name, (x0, y0, x1, y1) in {**FP_ZONES, **REDACTION_ZONES}.items():
        crop = both[max(0, y0):y1, max(0, x0):x1]
        if crop.size:
            cv2.imwrite(os.path.join(HERE, f"zone_{name}.png"), crop)

    result = {
        "note": "box assigned to a zone by CENTRE containment; zones read off the render by eye, rects published for re-check",
        "zones_px": {**FP_ZONES, **REDACTION_ZONES},
        "old_uncapped_total": len(old_boxes),
        "new_total": len(new_boxes),
        "old_in_fp_zones": tally(old_boxes, FP_ZONES),
        "new_in_fp_zones": tally(new_boxes, FP_ZONES),
        "old_in_redaction": tally(old_boxes, REDACTION_ZONES),
        "new_in_redaction": tally(new_boxes, REDACTION_ZONES),
    }
    result["old_fp_zone_total"] = sum(result["old_in_fp_zones"].values())
    result["new_fp_zone_total"] = sum(result["new_in_fp_zones"].values())
    result["old_redaction_total"] = sum(result["old_in_redaction"].values())
    result["new_redaction_total"] = sum(result["new_in_redaction"].values())

    with open(os.path.join(HERE, "zone_tally.json"), "w") as handle:
        json.dump(result, handle, indent=1)

    print(json.dumps({k: v for k, v in result.items() if k != "zones_px"}, indent=1))


if __name__ == "__main__":
    main()
