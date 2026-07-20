"""Fine-tune a small YOLO detector for P&ID symbols on CPU (arm64).

Deliberately conservative: yolov8n by default, small image size, few epochs, so the run
completes on an Apple-Silicon CPU without a GPU. Tune up only once a baseline run is honest.

The held-out test set (experiments/multiscale-detection/truth_data.py) is a DIFFERENT page,
hand-annotated by qa-engineer, and is NEVER referenced here — training and validation use only
the Kaggle dataset splits emitted by prepare_data.py.

Usage:
    .venv-ocr/bin/python experiments/yolo-symbol-detection/train.py \
        --data experiments/yolo-symbol-detection/dataset/data.yaml \
        --model yolov8n.pt --epochs 40 --imgsz 640

Reports mAP50, mAP50-95 and per-class AP after training; weights land under
experiments/yolo-symbol-detection/runs/.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_DATA = HERE / "dataset" / "data.yaml"
DEFAULT_PROJECT = HERE / "runs"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--model", type=str, default="yolov8n.pt", help="base weights or .yaml")
    parser.add_argument("--epochs", type=int, default=40)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--device", type=str, default="cpu", help="cpu | mps | 0")
    parser.add_argument("--name", type=str, default="pid-symbols-n")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if not args.data.exists():
        sys.exit(
            f"ABORT: data config not found: {args.data}\n"
            "Run prepare_data.py first to emit data.yaml from the downloaded dataset."
        )

    # Imported here so --help works without ultralytics loaded (heavy import).
    from ultralytics import YOLO

    model = YOLO(args.model)
    results = model.train(
        data=str(args.data),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        project=str(DEFAULT_PROJECT),
        name=args.name,
        exist_ok=True,
        plots=True,
    )

    metrics = model.val(data=str(args.data), device=args.device)
    print("\n=== VALIDATION METRICS ===")
    print(f"mAP50:    {metrics.box.map50:.4f}")
    print(f"mAP50-95: {metrics.box.map:.4f}")
    names = model.names
    for idx, ap in enumerate(metrics.box.maps):
        label = names.get(idx, str(idx)) if isinstance(names, dict) else names[idx]
        print(f"  AP50-95[{label}]: {ap:.4f}")
    print(f"\nWeights: {results.save_dir}/weights/best.pt")


if __name__ == "__main__":
    main()
