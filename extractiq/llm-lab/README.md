# ExtractIQ Qwen VL Lab

This folder is a standalone test harness for running P&ID extraction through an open-source vision-language model without connecting to the ExtractIQ frontend.

The first testing phase uses **context-conditioned inference**, not fine-tuning. In plain English: we give Qwen the rendered P&ID page, zoomed tiles, and ExtractIQ context documents inside the prompt, then ask it to output the same JSON shape as the app. This is the right first step before spending time and money on LoRA/fine-tuning.

## Recommended Model

- Base model: `Qwen/Qwen3-VL-32B-Instruct-FP8`
- Serving runtime: `vLLM` OpenAI-compatible server
- Client script: `extract_pid_qwen.py`

## Folder Layout

```text
llm-lab/
  context/          copied ExtractIQ context docs
  pids/             copied sample P&ID PDFs
  output/           generated JSON files
  extract_pid_qwen.py
  requirements.txt
```

## Manager Test Commands

### 1. Create a Python environment for Client script

On Windows PowerShell:

```powershell
cd <path-to-extractiq>\llm-lab
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
```

On Linux/macOS:

```bash
cd /path/to/extractiq/llm-lab
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements.txt
```

### 2. Start Qwen on the GPU machine

Run this on the AWS/GPU machine, not necessarily on the laptop:

```bash
python3.11 -m venv qwen-vllm
source qwen-vllm/bin/activate
python -m pip install --upgrade pip
pip install "vllm>=0.11.0" "transformers>=4.57.0" qwen-vl-utils

vllm serve Qwen/Qwen3-VL-32B-Instruct-FP8 \
  --served-model-name qwen3-vl-32b \
  --host 0.0.0.0 \
  --port 8000 \
  --tensor-parallel-size 2 \
  --trust-remote-code \
  --max-model-len 32768 \
  --limit-mm-per-prompt image=10
```

If the machine has 4 GPUs, change `--tensor-parallel-size 2` to `--tensor-parallel-size 4`.

If testing on the same machine, the API base is:

```text
http://127.0.0.1:8000/v1
```

If the Qwen server is on AWS, use:

```text
http://<aws-public-ip-or-private-dns>:8000/v1
```

Keep port `8000` locked down to your IP or tunnel it over SSH. Do not leave it open to the public internet.

### 3. Run extraction on a sample P&ID

From `llm-lab/`:

```powershell
python .\extract_pid_qwen.py `
  --input ".\pids\DOC-01063_PID.pdf" `
  --page 1 `
  --context-dir ".\context" `
  --api-base "http://127.0.0.1:8000/v1" `
  --model "qwen3-vl-32b" `
  --output ".\output\DOC-01063_qwen.json"
```

Linux/macOS equivalent:

```bash
python ./extract_pid_qwen.py \
  --input "./pids/DOC-01063_PID.pdf" \
  --page 1 \
  --context-dir "./context" \
  --api-base "http://127.0.0.1:8000/v1" \
  --model "qwen3-vl-32b" \
  --output "./output/DOC-01063_qwen.json"
```

The script writes JSON to `output/`. Send that JSON back for review.

## What To Evaluate

Check the returned JSON for:

- Did it find visible tags, valves, instruments, line labels, and source symbols?
- Are `boundingBox` coordinates close enough to the evidence?
- Did it avoid hallucinating unreadable tags?
- Are confidence scores lower for uncertain/dense areas?
- Does `evidenceText` point to actual visible drawing evidence?
- Is methane relevance justified by stream/service context rather than guessed blindly?

## About Training

Do not fine-tune first. Run at least 10-20 P&ID pages through this harness and collect:

- the model JSON,
- reviewer corrected JSON,
- missed tags/regions,
- rejected false positives.

If Qwen is consistently close but makes repeatable mistakes, then fine-tune with QLoRA/LoRA using those corrected examples. If it misses too much visually, improve rendering/tiling/snapshot crops before fine-tuning.

