#!/usr/bin/env python
"""
LoRA fine-tuning entrypoint for the in-house model lab.

This is intended for a heavier GPU machine. The seed dataset created by
build_seed_dataset.py is small and should be expanded with human-reviewed P&ID
examples before serious training.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path


LAB_ROOT = Path(__file__).resolve().parents[1]


def format_example(example: dict) -> str:
    messages = example["messages"]
    rendered = []
    for message in messages:
        rendered.append(f"<|{message['role']}|>\n{message['content']}")
    return "\n".join(rendered)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="Qwen/Qwen2.5-7B-Instruct")
    parser.add_argument("--dataset", type=Path, default=LAB_ROOT / "datasets" / "seed_sft.jsonl")
    parser.add_argument("--output-dir", type=Path, default=LAB_ROOT / "models" / "pid-lora")
    parser.add_argument("--max-steps", type=int, default=100)
    parser.add_argument("--learning-rate", type=float, default=2e-4)
    args = parser.parse_args()

    try:
        from datasets import load_dataset
        from peft import LoraConfig
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from trl import SFTConfig, SFTTrainer
    except Exception as exc:
        raise SystemExit(
            "Missing training dependencies. Install requirements.txt on the target GPU machine first. "
            f"Original error: {exc}"
        )

    dataset = load_dataset("json", data_files=str(args.dataset), split="train")
    dataset = dataset.map(lambda item: {"text": format_example(item)})

    tokenizer = AutoTokenizer.from_pretrained(args.model, trust_remote_code=True)
    model = AutoModelForCausalLM.from_pretrained(
        args.model,
        device_map="auto",
        trust_remote_code=True,
    )

    peft_config = LoraConfig(
        r=16,
        lora_alpha=32,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
    )
    train_config = SFTConfig(
        output_dir=str(args.output_dir),
        max_steps=args.max_steps,
        learning_rate=args.learning_rate,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=8,
        logging_steps=5,
        save_steps=50,
        dataset_text_field="text",
    )
    trainer = SFTTrainer(
        model=model,
        args=train_config,
        train_dataset=dataset,
        peft_config=peft_config,
        processing_class=tokenizer,
    )
    trainer.train()
    trainer.save_model(str(args.output_dir))
    tokenizer.save_pretrained(str(args.output_dir))
    print(f"Wrote LoRA adapter to {args.output_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

