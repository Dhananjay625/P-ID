#!/usr/bin/env python3
"""
STANDALONE EXPERIMENT — targeted vision pass over untagged-symbol regions.

NOT part of the live Path B pipeline. Touches no DB, no candidate/validation
code. Reads the stored DOC-EXAMPLE render + OCR anchors, crops flange-candidate
regions, sends each crop to a vision model, and records the structured answer
plus real cost/latency. Output is JSON for inspection only.

Run:
  OPENAI_API_KEY=... .venv-ocr/bin/python experiments/vision-flange-probe/probe.py
"""
import os, sys, json, time, base64, io, re, sqlite3, urllib.request
from PIL import Image

PAGE = "data/renders/doc-1784027324373-w7og0evs/pages/page-1.png"
DB = "data/extractiq.sqlite"
DOC_ID = "doc-1784027324373-w7og0evs"
OUT_DIR = "experiments/vision-flange-probe"
CROPS = os.path.join(OUT_DIR, "crops")
MODEL = os.environ.get("PROBE_MODEL", "gpt-5.4-mini")
PAD = 190  # px padding around each anchor -> ~380px crop
DEDUPE_PX = 70  # merge anchors whose centres are within this distance

# --- Candidate-region generation (step 1 of the spec) --------------------------
# The flange serials are NOT printed, so detect_symbols.py (circles + valve
# polygons) cannot find flanges. Instead we flag every printed FLANGE/REDUCER
# anchor in the OCR output -- the "FL" markers and the DN-transition labels
# (e.g. 50x25, 100x50) -- which are exactly the tagless-symbol locations the
# untagged register rows live at. This is the automatic candidate source.
DN_PAIR = re.compile(r'^\d{1,3}\s*[xX×]\s*\d{1,3}$')
FL = re.compile(r'^FL$', re.I)


def _center(bbox_json):
    d = json.loads(bbox_json)
    return int(d.get("x", 0) + d.get("width", 0) / 2), int(d.get("y", 0) + d.get("height", 0) / 2)


def load_candidate_regions():
    con = sqlite3.connect(DB)
    rows = con.execute(
        "SELECT cleaned_text, bbox_json FROM ocr_results WHERE document_id=?", (DOC_ID,)
    ).fetchall()
    con.close()
    raw = []
    for text, bbox in rows:
        t = (text or "").strip()
        role = None
        if FL.match(t):
            role = "flange"
        elif DN_PAIR.match(t):
            role = "reducer"
        if role:
            try:
                cx, cy = _center(bbox)
            except Exception:
                continue
            raw.append({"cx": cx, "cy": cy, "role": role, "anchor": t})
    # dedupe near-duplicate OCR boxes. FL (flange) markers sort first so that at a
    # flanged-reducer cluster the flange role wins the merge, not the DN label.
    kept = []
    for r in sorted(raw, key=lambda z: (z["role"] != "flange", z["cy"], z["cx"])):
        if any(abs(r["cx"] - k["cx"]) < DEDUPE_PX and abs(r["cy"] - k["cy"]) < DEDUPE_PX for k in kept):
            continue
        kept.append(r)
    regions = []
    for i, r in enumerate(kept):
        prefix = "FL" if r["role"] == "flange" else "RED"
        regions.append({"id": f"{prefix}_{i:02d}", **r})
    # two hand-placed negative controls to measure false positives
    regions.append({"id": "CTRL_instrument", "cx": 3150, "cy": 700, "role": "instrument_balloon", "anchor": "360.1.RB.xxx"})
    regions.append({"id": "CTRL_blank", "cx": 700, "cy": 1850, "role": "blank_pipe_or_empty", "anchor": "none"})
    return regions


REGIONS = load_candidate_regions()

PROMPT = (
    "This is a cropped region from a Piping & Instrumentation Diagram (P&ID). "
    "Identify the single most prominent piping component at the CENTER of this crop. "
    "Choose its type from this controlled vocabulary: "
    "flange, monoflange, reducer, valve, valve-instrument (instrument balloon/bubble), "
    "valve-safety (PSV/relief), pipe-only (no component), other. "
    "Also report any identifying text or number printed inside or immediately next to it "
    "(e.g. a tag like 360.1.xxx, or a DN size like 50 or 50x25). "
    "Respond with STRICT JSON only, no prose: "
    '{"symbol_type": "<one vocab term>", "visible_text": "<text or empty>", "confidence": <0-100 int>}'
)


def crop_region(im, r):
    x0 = max(0, r["cx"] - PAD); y0 = max(0, r["cy"] - PAD)
    x1 = min(im.width, r["cx"] + PAD); y1 = min(im.height, r["cy"] + PAD)
    return im.crop((x0, y0, x1, y1))


def call_openai_vision(data_url, api_key):
    body = {
        "model": MODEL,
        "input": [{
            "role": "user",
            "content": [
                {"type": "input_text", "text": PROMPT},
                {"type": "input_image", "image_url": data_url},
            ],
        }],
    }
    req = urllib.request.Request(
        "https://api.openai.com/v1/responses",
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=90) as resp:
        raw = json.loads(resp.read().decode())
    latency = time.time() - t0
    # Extract text from Responses API output
    text = ""
    for item in raw.get("output", []):
        for c in item.get("content", []):
            if c.get("type") == "output_text":
                text += c.get("text", "")
    usage = raw.get("usage", {})
    return text.strip(), usage, latency


# gpt-5.4-mini published pricing (USD per 1M tokens). Adjust if pricing changes.
PRICE_IN = 0.25 / 1_000_000
PRICE_OUT = 2.00 / 1_000_000


def main():
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        print("OPENAI_API_KEY not set", file=sys.stderr); sys.exit(1)
    os.makedirs(CROPS, exist_ok=True)
    im = Image.open(PAGE).convert("RGB")

    results = []
    tot_cost = 0.0
    tot_lat = 0.0
    for r in REGIONS:
        c = crop_region(im, r)
        cpath = os.path.join(CROPS, r["id"] + ".png")
        c.save(cpath)
        buf = io.BytesIO(); c.save(buf, format="PNG")
        data_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        try:
            text, usage, latency = call_openai_vision(data_url, api_key)
        except Exception as e:
            results.append({**r, "error": str(e)}); print(f"{r['id']}: ERROR {e}"); continue
        it = usage.get("input_tokens", 0); ot = usage.get("output_tokens", 0)
        cost = it * PRICE_IN + ot * PRICE_OUT
        tot_cost += cost; tot_lat += latency
        parsed = None
        try:
            parsed = json.loads(text)
        except Exception:
            pass
        rec = {**r, "raw": text, "parsed": parsed, "input_tokens": it,
               "output_tokens": ot, "cost_usd": round(cost, 6), "latency_s": round(latency, 2)}
        results.append(rec)
        st = (parsed or {}).get("symbol_type", "?")
        vt = (parsed or {}).get("visible_text", "")
        print(f"{r['id']:16} role={r['role']:22} -> type={st:20} text='{vt}' "
              f"({it}in/{ot}out, ${cost:.5f}, {latency:.1f}s)")

    # Score: is the model's type consistent with the anchor's role?
    CORRECT = {
        "flange": {"flange", "monoflange"},
        "reducer": {"reducer"},
        "instrument_balloon": {"valve-instrument"},
        "blank_pipe_or_empty": {"pipe-only"},
    }
    by_role = {}
    for r in results:
        if "error" in r:
            continue
        role = r["role"]
        got = (r.get("parsed") or {}).get("symbol_type", "")
        hit = got in CORRECT.get(role, set())
        d = by_role.setdefault(role, {"n": 0, "type_hits": 0})
        d["n"] += 1
        d["type_hits"] += 1 if hit else 0

    flange = by_role.get("flange", {"n": 0, "type_hits": 0})
    summary = {
        "model": MODEL, "n_calls": len([x for x in results if "error" not in x]),
        "n_flange_candidates": flange["n"],
        "flange_type_hits": flange["type_hits"],
        "flange_type_accuracy": round(flange["type_hits"] / max(1, flange["n"]), 3),
        "serial_recovered": 0,  # structurally impossible; asserted, then verified below
        "by_role": by_role,
        "total_cost_usd": round(tot_cost, 5),
        "avg_cost_per_call_usd": round(tot_cost / max(1, len(results)), 6),
        "avg_latency_s": round(tot_lat / max(1, len(results)), 2),
    }
    # verify the "no serial recoverable" claim: count any answer containing a 360.1.NNN serial
    serial_re = re.compile(r'360\.1\.\d{3}')
    summary["serial_recovered"] = sum(
        1 for r in results
        if "error" not in r and serial_re.search(((r.get("parsed") or {}).get("visible_text") or ""))
    )
    out = {"summary": summary, "results": results}
    with open(os.path.join(OUT_DIR, "results.json"), "w") as f:
        json.dump(out, f, indent=2)
    print("\nSUMMARY:", json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
