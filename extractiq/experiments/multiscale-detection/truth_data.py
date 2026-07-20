"""
Hand-annotated symbol truth for DOC-EXAMPLE page 1. Shared by Step A (Hough tune) and Step B
(multi-scale). Standalone data module; imports nothing, mutates nothing.

REGION 1 is copied VERBATIM from experiments/line-topology-localization/truth_check.py:26-49
(the prior experiment's annotation) so the two experiments are directly comparable. Do not
"improve" R1 -- its value is that it is unchanged.

REGION 2 is new, added because tuning param2 against R1's THREE balloons would be overfitting:
param2 is the accumulator threshold that most directly governs balloon detection, so the tuning
set must contain enough balloons to see where they start dying. R2 was read off the page at 1.7x
with a 50px coordinate grid, same method as R1. Balloons 3 -> 8, valves 7 -> 16.

STILL A SMALL SAMPLE: one page, two regions. Every rate derived from this is a sample rate and is
reported as such. Symbols clipped by a region edge are EXCLUDED, not guessed.
"""

REGION_1 = (3050, 480, 3650, 900)
REGION_2 = (2950, 1100, 3800, 1700)

# (name, x0, y0, x1, y1) full-res page px.
VALVES_R1 = [
    ("r1_reducer_50x25_left",   3200, 521, 3229, 539),
    ("r1_gate_valve_bowtie",    3243, 521, 3284, 541),
    ("r1_reducer_50x25_right",  3305, 521, 3334, 539),
    ("r1_globe_valve_50",       3366, 514, 3402, 546),
    ("r1_globe_valve_20_left",  3130, 560, 3170, 596),
    ("r1_globe_valve_20_right", 3325, 560, 3365, 596),
    ("r1_spectacle_blind",      3421, 842, 3466, 871),
]

BALLOONS_R1 = [
    ("r1_PDIC_062", 3411, 679, 3480, 744),   # circle-in-SQUARE (DCS/shared-display, ISA)
    ("r1_PIT_062",  3411, 753, 3477, 818),
    ("r1_PV_062",   3157, 773, 3223, 837),
]

VALVES_R2 = [
    ("r2_reducer_50x25_left",   3200, 1279, 3232, 1300),
    ("r2_gate_valve_bowtie",    3238, 1279, 3285, 1300),
    ("r2_reducer_50x25_right",  3303, 1279, 3335, 1300),
    ("r2_globe_valve_50",       3365, 1271, 3403, 1309),
    ("r2_globe_valve_20_left",  3132, 1320, 3171, 1359),
    ("r2_globe_valve_20_right", 3332, 1320, 3371, 1359),
    ("r2_spectacle_upper",      3426, 1234, 3468, 1256),
    ("r2_spectacle_lower",      3426, 1620, 3468, 1644),
    ("r2_globe_50_left",        2979, 1479, 3018, 1518),
]

BALLOONS_R2 = [
    ("r2_PV_063",   3162, 1165, 3221, 1226),
    ("r2_PIT_063",  3418, 1150, 3474, 1209),
    ("r2_PDIC_064", 3412, 1459, 3476, 1524),  # circle-in-SQUARE
    ("r2_PIT_064",  3418, 1532, 3474, 1594),
    ("r2_PV_064",   3168, 1553, 3224, 1612),
]

# Rounded-rect LINE LABELS (360.1.RB.xxx). NOT symbols -- any detection here is a false positive
# sitting in the DRAWING AREA, invisible to the notes/stamp zone tally. Counted separately.
LINE_LABELS = [
    ("r1_RB_570", 3113, 612, 3228, 634),
    ("r1_RB_569", 3288, 612, 3403, 634),
    ("r1_RB_451", 3113, 665, 3228, 687),
    ("r1_RB_453", 3283, 825, 3398, 847),
    ("r2_RB_456", 3288, 1198, 3403, 1220),
    ("r2_RB_576", 3113, 1465, 3228, 1487),
    ("r2_RB_577", 3283, 1465, 3398, 1487),
]

VALVES = VALVES_R1 + VALVES_R2
BALLOONS = BALLOONS_R1 + BALLOONS_R2
REGIONS = (REGION_1, REGION_2)

# False-positive zones, verbatim from experiments/line-topology-localization/zone_tally.json.
FP_ZONES = {
    "notes_block":            (140, 2030, 1400, 2500),
    "approval_revision":      (780, 2480, 3960, 2740),
    "border_numerals_top":    (0, 0, 3969, 60),
    "border_numerals_bottom": (0, 2750, 3969, 2806),
    "border_letters_left":    (0, 0, 60, 2806),
    "border_letters_right":   (3910, 0, 3969, 2806),
    "title_block_right":      (3400, 2480, 3969, 2806),
}


def as_rect(box):
    b = box["bbox"]
    return (b["x"], b["y"], b["x"] + b["width"], b["y"] + b["height"])


def centre(rect):
    return ((rect[0] + rect[2]) / 2.0, (rect[1] + rect[3]) / 2.0)


def contains(rect, point):
    return rect[0] <= point[0] <= rect[2] and rect[1] <= point[1] <= rect[3]


def hits(truth_rect, box):
    """Same 'on/near' test as the prior experiment (truth_check.py:66): either centre inside the
    other's rect. Generous on purpose -- this measures LOCALIZATION, not box tightness."""
    box_rect = as_rect(box)
    return contains(truth_rect, centre(box_rect)) or contains(box_rect, centre(truth_rect))


def in_any_region(box):
    c = centre(as_rect(box))
    return any(contains(r, c) for r in REGIONS)


def count_hits(boxes, truth):
    """Returns (n_found, {name: n_boxes_on_it}). n_boxes>1 flags double-counting."""
    detail = {}
    for label, *rect in truth:
        detail[label] = sum(1 for b in boxes if hits(tuple(rect), b))
    return sum(1 for v in detail.values() if v > 0), detail


def count_in_fp_zones(boxes):
    counts = {name: 0 for name in FP_ZONES}
    for box in boxes:
        c = centre(as_rect(box))
        for name, rect in FP_ZONES.items():
            if contains(rect, c):
                counts[name] += 1
                break
    return counts
