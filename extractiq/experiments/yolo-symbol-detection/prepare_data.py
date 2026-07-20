"""Prepare the Kaggle `hristohristov21/pid-symbols` archive into a clean YOLO dataset.

Runs a LEGITIMACY GATE first (task #6/#7): the archive must carry a LICENSE file, or the
script aborts without touching anything downstream. The Kaggle dataset is AGPL and is the
training data behind the project's `best.pt`, so provenance must be visible on disk.

Nothing here is invented: class names, splits and counts are all read from the extracted
archive. The script only normalises the layout into a `data.yaml` ultralytics can train on
and reports an honest class distribution. It never fabricates labels or a stand-in dataset.

Usage:
    .venv-ocr/bin/python experiments/yolo-symbol-detection/prepare_data.py \
        --raw experiments/yolo-symbol-detection/raw \
        --out experiments/yolo-symbol-detection/dataset

Immutable style: every function returns new data; no global mutation.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import yaml

IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff"})
SPLIT_ALIASES = {
    "train": "train",
    "training": "train",
    "valid": "val",
    "validation": "val",
    "val": "val",
    "test": "test",
    "testing": "test",
}
LICENSE_NAMES = ("LICENSE", "LICENSE.txt", "LICENSE.md", "COPYING", "license")


def find_license(root: Path) -> Path | None:
    """Return the first LICENSE-like file anywhere under root, or None."""
    for path in sorted(root.rglob("*")):
        if path.is_file() and path.name in LICENSE_NAMES:
            return path
    return None


def legitimacy_gate(root: Path) -> Path:
    """Abort unless the archive carries a LICENSE file. Returns its path."""
    if not root.exists():
        sys.exit(f"ABORT: raw dataset dir does not exist: {root}")
    license_path = find_license(root)
    if license_path is None:
        sys.exit(
            "ABORT (legitimacy gate): no LICENSE/COPYING file found under "
            f"{root}. Refusing to prepare a dataset with no visible licence. "
            "Confirm the Kaggle archive was downloaded intact (it is AGPL)."
        )
    return license_path


def load_source_yaml(root: Path) -> dict:
    """Load the first data.yaml/data.yml the archive ships, or {} if none."""
    for name in ("data.yaml", "data.yml"):
        for path in sorted(root.rglob(name)):
            with path.open("r", encoding="utf-8") as handle:
                return yaml.safe_load(handle) or {}
    return {}


def class_names_from_yaml(source: dict) -> list[str] | None:
    """Extract an ordered class-name list from a ships-with-archive data.yaml."""
    names = source.get("names")
    if isinstance(names, list):
        return [str(n) for n in names]
    if isinstance(names, dict):
        return [str(names[k]) for k in sorted(names, key=int)]
    return None


def find_split_dirs(root: Path) -> dict[str, Path]:
    """Map canonical split -> the directory that contains its images/ and labels/."""
    found: dict[str, Path] = {}
    for path in root.rglob("images"):
        if not path.is_dir():
            continue
        parent = path.parent
        canonical = SPLIT_ALIASES.get(parent.name.lower())
        if canonical and canonical not in found:
            found[canonical] = parent
    return found


def list_label_files(split_dir: Path) -> list[Path]:
    labels_dir = split_dir / "labels"
    if not labels_dir.is_dir():
        return []
    return sorted(p for p in labels_dir.glob("*.txt") if p.name != "classes.txt")


def parse_label_file(path: Path, num_classes: int) -> tuple[list[int], list[str]]:
    """Return (class_ids, errors) for one YOLO label file. Pure: reads, returns."""
    class_ids: list[int] = []
    errors: list[str] = []
    for lineno, raw in enumerate(path.read_text().splitlines(), start=1):
        line = raw.strip()
        if not line:
            continue
        parts = line.split()
        if len(parts) != 5:
            errors.append(f"{path.name}:{lineno} expected 5 fields, got {len(parts)}")
            continue
        try:
            cid = int(parts[0])
            coords = [float(v) for v in parts[1:]]
        except ValueError:
            errors.append(f"{path.name}:{lineno} non-numeric field")
            continue
        if num_classes and not (0 <= cid < num_classes):
            errors.append(f"{path.name}:{lineno} class id {cid} out of range")
        if any(not (0.0 <= v <= 1.0) for v in coords):
            errors.append(f"{path.name}:{lineno} coord outside [0,1]")
        class_ids.append(cid)
    return class_ids, errors


def analyze_split(split_dir: Path, num_classes: int) -> dict:
    """Count images, label files and per-class instances for one split."""
    label_files = list_label_files(split_dir)
    images = [p for p in (split_dir / "images").glob("*") if p.suffix.lower() in IMAGE_EXTS]
    per_class: dict[int, int] = {}
    errors: list[str] = []
    for label_file in label_files:
        ids, errs = parse_label_file(label_file, num_classes)
        errors.extend(errs)
        for cid in ids:
            per_class[cid] = per_class.get(cid, 0) + 1
    return {
        "images": len(images),
        "label_files": len(label_files),
        "instances": sum(per_class.values()),
        "per_class": per_class,
        "errors": errors,
    }


def build_report(splits: dict[str, dict], names: list[str]) -> str:
    lines = ["# YOLO symbol dataset — preparation summary", ""]
    total_instances = sum(s["instances"] for s in splits.values())
    lines.append(f"- classes: {len(names)}")
    lines.append(f"- splits: {', '.join(sorted(splits))}")
    lines.append(f"- total labelled instances: {total_instances}")
    lines.append("")
    lines.append("## Per-split")
    for split in sorted(splits):
        s = splits[split]
        lines.append(
            f"- **{split}**: {s['images']} images, {s['label_files']} label files, "
            f"{s['instances']} instances, {len(s['errors'])} format errors"
        )
    lines.append("")
    lines.append("## Per-class instance counts (all splits)")
    totals: dict[int, int] = {}
    for s in splits.values():
        for cid, n in s["per_class"].items():
            totals[cid] = totals.get(cid, 0) + n
    for cid in sorted(totals):
        name = names[cid] if 0 <= cid < len(names) else f"<unknown id {cid}>"
        lines.append(f"- {cid} {name}: {totals[cid]}")
    absent = [n for i, n in enumerate(names) if totals.get(i, 0) == 0]
    if absent:
        lines.append("")
        lines.append(f"## Classes with ZERO instances: {', '.join(absent)}")
    return "\n".join(lines) + "\n"


def write_data_yaml(out_dir: Path, splits: dict[str, dict], names: list[str], src_root: Path) -> Path:
    doc = {"path": str(src_root.resolve()), "names": names}
    for split, canonical in (("train", "train"), ("val", "val"), ("test", "test")):
        if canonical in splits:
            doc[split] = str((splits[canonical]["dir"] / "images").resolve())
    out_path = out_dir / "data.yaml"
    out_path.write_text(yaml.safe_dump(doc, sort_keys=False), encoding="utf-8")
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", required=True, type=Path, help="extracted Kaggle archive dir")
    parser.add_argument("--out", required=True, type=Path, help="output dir for data.yaml + summary")
    args = parser.parse_args()

    license_path = legitimacy_gate(args.raw)
    print(f"[gate] LICENSE found: {license_path}")

    source_yaml = load_source_yaml(args.raw)
    names = class_names_from_yaml(source_yaml)
    if not names:
        sys.exit(
            "ABORT: could not read class names from any data.yaml in the archive. "
            "Inspect the extracted layout before proceeding."
        )
    print(f"[classes] {len(names)}: {names}")

    split_dirs = find_split_dirs(args.raw)
    if not split_dirs:
        sys.exit("ABORT: no images/ + labels/ split directories found under the archive.")

    splits: dict[str, dict] = {}
    for split, directory in split_dirs.items():
        stats = analyze_split(directory, len(names))
        stats["dir"] = directory
        splits[split] = stats

    total_errors = sum(len(s["errors"]) for s in splits.values())
    if total_errors:
        print(f"[warn] {total_errors} label-format issues; see summary.md")

    args.out.mkdir(parents=True, exist_ok=True)
    data_yaml = write_data_yaml(args.out, splits, names, args.raw)
    report = build_report(splits, names)
    (args.out / "summary.md").write_text(report, encoding="utf-8")

    print(f"[out] wrote {data_yaml}")
    print(f"[out] wrote {args.out / 'summary.md'}")
    print(report)


if __name__ == "__main__":
    main()
