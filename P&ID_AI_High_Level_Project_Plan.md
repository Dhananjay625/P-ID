# P&ID AI High-Level Project Plan

Prototype, Third-Party AI Options, Local Model Pathway, Hardware Requirements, and Release Timeline

Prepared for Bureau Veritas Australia stakeholders | 9 June 2026

## Table of Contents
- [1. Executive Summary](#1-executive-summary)
- [2. Current Context and Core User Need](#2-current-context-and-core-user-need)
- [3. Prototype Scope](#3-prototype-scope)
- [4. Target Output Format](#4-target-output-format)
- [5. Third-Party AI Options for the Prototype](#5-third-party-ai-options-for-the-prototype)
- [6. Data Confidentiality and Governance](#6-data-confidentiality-and-governance)
- [7. Future Local/Open-Source Model Pathway](#7-future-localopen-source-model-pathway)
- [8. Computer and Infrastructure Requirements](#8-computer-and-infrastructure-requirements)
- [9. High-Level Architecture](#9-high-level-architecture)
- [10. Release Timeline](#10-release-timeline)
- [11. Success Criteria](#11-success-criteria)
- [12. Key Risks and Mitigations](#12-key-risks-and-mitigations)
- [13. Recommended Next Steps](#13-recommended-next-steps)
- [14. Assumptions](#14-assumptions)
- [15. Source and Reference Appendix](#15-source-and-reference-appendix)

## 1. Executive Summary

Bureau Veritas Australia has identified a clear opportunity to reduce manual effort in P&ID review by using AI to read, analyse, and extract structured data from Process and Instrumentation Diagrams. The near-term goal is not to replace engineering judgement. The goal is to build a practical prototype that can process non-confidential example drawings, produce a structured extraction table, highlight uncertainty, and let BV users validate or correct the results before export.

The prototype should focus on the highest-value first capability: automated extraction of LDAR/P&ID register information from P&IDs. The supplied email thread and local example folder point to a workflow where users currently spend significant manual time extracting line, valve, instrument, stream, and tag information. The system should therefore prioritise reliable extraction, evidence display, and human-in-the-loop review before attempting broader automation such as full compliance checking or cross-document traceability.

Initially, the prototype can use third-party multimodal AI services because the data will be non-confidential example material. This allows the team to move quickly, compare vendor capability, and learn what the extraction workflow needs. However, the architecture should be designed from the beginning so that the AI provider can be replaced later by a local open-source vision-language model or a BV-trained/private model. This is essential because production P&IDs may contain confidential client asset, process, safety, and operational information.

> **Recommendation:** Recommended direction: build a vendor-agnostic prototype using non-confidential example data, benchmark OpenAI, Anthropic, and Google Gemini evenly, collect human corrections as training/evaluation data, and plan for a private/local model pathway before confidential drawings are processed.

## 2. Current Context and Core User Need

The project context shows a demand for an AI-powered dashboard that can read P&IDs in printed or digital form, extract critical engineering data, and support downstream engineering, quality, risk, and compliance workflows. The immediate user pain is repetitive manual extraction and validation. The broader business opportunity is a reusable dashboard that can support faster design review, better documentation quality, and future integration with BV reporting or document management systems.

The strongest first use case is LDAR-oriented extraction, especially identifying components, tags, line numbers, stream codes, and methane-relevant sources. The provided requirements emphasise methane-containing components and pipelines, with service codes such as PG, NG, FG, CG, MG, RG, SG, and HC being useful clues. The solution should not assume these codes are the only evidence of methane relevance; it should combine stream code analysis, equipment context, drawing notes, legends, and human validation.

The email thread also identifies later capabilities: data validation and completeness checks, cross-document linking between UFDs/PFDs and detailed P&IDs, and broader dashboard features. These are important, but they depend on reliable extraction. For that reason, the prototype should treat extraction and annotation as the foundation.

## 3. Prototype Scope

The prototype should be a working dashboard rather than a static demonstration. Users should be able to upload an example P&ID, run extraction, inspect the AI output, correct mistakes, and export a register. The first release does not need to solve every P&ID use case. It needs to prove that the workflow can reduce manual extraction time while keeping experts in control.

### 3.1 In-Scope Prototype Capabilities

- Upload non-confidential P&ID PDFs or page images.
- Render each page to high-resolution images suitable for visual AI processing.
- Split dense drawings into manageable page regions or grids so small tags and symbols are not missed.
- Run extraction through a third-party multimodal AI provider using a common extraction schema.
- Extract candidate rows for LDAR/P&ID register fields, including tag, source type, subtype, DN size, stream phase, stream code, and document metadata.
- Identify methane-relevant candidates using stream codes, equipment context, drawing notes, and model reasoning.
- Show confidence scores and uncertainty reasons per row.
- Show evidence for each row, including source page, approximate region, extracted text, and any relevant notes or legend references.
- Allow BV users to approve, reject, edit, or add rows.
- Export validated results to XLSX and CSV using the current template structure.
- Store AI outputs, user corrections, and validation status for later model evaluation and training.

### 3.2 Out-of-Scope for the First Prototype

- Processing confidential client drawings through public third-party AI APIs.
- Fully automated compliance sign-off without human review.
- Replacing BV technical judgement or engineering approval workflows.
- Full cross-document traceability across all UFDs, PFDs, P&IDs, and document management systems.
- Training a proprietary BV model from scratch during the initial prototype.

## 4. Target Output Format

The current output target is the supplied Excel template. The prototype should use this as the first formal output contract because it gives users a familiar review/export structure and keeps the early implementation focused. Additional internal metadata can be stored separately, but the exported file should preserve the expected columns.

| # | Output column |
|---:|---|
| 1 | Plant |
| 2 | Process |
| 3 | P&ID |
| 4 | Document title |
| 5 | Reference equipment |
| 6 | Source type |
| 7 | Progressive n° |
| 8 | Source subtype |
| 9 | Tag |
| 10 | DN (mm) |
| 11 | Insulation |
| 12 | Indication of accessibility |
| 13 | Stream phase |
| 14 | Stream code |

The system should also maintain non-export metadata for each row: source file, page number, drawing region, raw extracted text, confidence values, methane reasoning, validation status, reviewer identity, review timestamp, and correction history. This extra metadata is critical for auditability and later model improvement, even if it is not included in the first client-facing Excel export.

## 5. Third-Party AI Options for the Prototype

The prototype should compare OpenAI, Anthropic Claude, and Google Gemini evenly. The aim is to choose the best practical provider for P&ID extraction after testing, not to make a theoretical vendor decision upfront. Each provider should be integrated behind the same internal AI adapter so the dashboard can send identical extraction tasks and compare accuracy, confidence quality, latency, cost, and failure modes.

| Option | Best use | Strengths | Constraints | Prototype role |
|---|---|---|---|---|
| OpenAI vision + structured outputs | Strong option for extracting JSON-like register rows from drawing images and evidence snippets. Structured Outputs can constrain responses to a schema, which is useful for the fixed Excel export format. | Good instruction following, strong vision models, explicit schema enforcement, straightforward API integration, and useful for building a repeatable extraction pipeline. | PDF pages may need preprocessing into images for best control. API cost depends on image/page token usage. Confidential data needs enterprise/legal approval before use. | Use as one of the first prototype candidates, especially for schema-bound extraction and confidence/evidence output. |
| Anthropic Claude visual PDF/image analysis | Strong option for visually understanding PDFs, diagrams, tables, and page context. Claude PDF support processes pages as text plus images, which aligns with P&ID-style drawings. | Good at long-context reasoning and document review; supports PDF workflows directly; useful for reasoning over notes, legends, and drawing context. | Precise spatial localization and counting still need human verification. Dense pages can be token-heavy. Confidential data needs approved private/enterprise handling. | Use as an equal prototype benchmark, especially for visual PDF analysis and explanatory reasoning around extracted rows. |
| Google Gemini document understanding | Strong option for native PDF/document understanding with multimodal prompting. Useful for testing cost-effective document processing and page-level extraction. | Native PDF understanding, mature cloud tooling, strong multimodal ecosystem, and practical pricing tiers for image/document inputs. | Vendor ecosystem and deployment model may influence procurement. Output schema reliability must be tested against the fixed register format. | Use as an equal prototype benchmark, especially for PDF-native processing and cost/performance comparison. |

For the prototype, the most important vendor evaluation criteria are extraction accuracy on P&ID tags and line labels, ability to follow a strict register schema, quality of reasoning around methane relevance, usefulness of evidence snippets, speed on large drawings, and cost per page. The team should also assess data retention, training usage, regional processing, enterprise controls, and whether vendor terms are acceptable for BV's data governance requirements.

Because all three providers can change model names, pricing, and availability over time, the product should not hard-code business logic around a specific vendor. The architecture should isolate provider-specific API calls inside adapters and keep the rest of the application focused on a stable extraction schema.

## 6. Data Confidentiality and Governance

The prototype must be explicit about data boundaries. Third-party AI should only receive non-confidential example drawings, public reference material, or approved synthetic/test data. Production client P&IDs may reveal plant design, operating conditions, control philosophy, safety systems, equipment arrangements, and emissions-relevant information. That information should not be sent to public AI APIs unless BV has a formally approved enterprise or private processing arrangement.

### 6.1 Prototype Data Rule

- Only non-confidential examples may be uploaded to third-party AI services.
- Files used for vendor testing should be logged with file name, source, date processed, provider, model, and purpose.
- Prompt text, model output, and user corrections should be stored in the project environment for reproducibility.
- Any accidental inclusion of confidential material should trigger immediate deletion/remediation procedures and review.

### 6.2 Production Data Direction

- Prefer local/open-source model inference or private cloud deployment for confidential drawings.
- If a third-party provider remains in production, use enterprise data terms, disabled provider training, retention controls, access controls, and audit logging.
- Maintain role-based access so only authorised BV users can view, correct, export, or approve extraction results.
- Treat user corrections and annotations as governed data assets because they can train or evaluate future models.

## 7. Future Local/Open-Source Model Pathway

The long-term goal should be to reduce reliance on third-party AI for sensitive P&ID workflows. That does not necessarily require building an LLM from scratch immediately. A more realistic path is to start with open-source vision-language models, evaluate them against the same P&ID benchmark set, fine-tune or adapt where justified, and eventually deploy a private inference service.

Qwen3-VL is currently a strong candidate family to track because it is an open vision-language model family with variants across different parameter sizes and latency/quality trade-offs. The project should also remain open to other document-focused VLMs and OCR-specialised models as the field changes. For P&IDs, the likely best production architecture may be hybrid: classical PDF rendering and OCR, symbol/layout detection, and a VLM/LLM layer for reasoning, classification, and structured extraction.

### 7.1 Recommended Model Evolution

1. Prototype with third-party AI to learn the workflow quickly using non-confidential examples.
2. Build a labelled benchmark set from example P&IDs and human-reviewed outputs.
3. Evaluate open-source VLMs such as Qwen3-VL against the same benchmark.
4. Add local OCR/layout tools where they improve small text, line labels, and region evidence.
5. Deploy a local/private inference service for confidential workflows once accuracy, latency, and governance are acceptable.
6. Consider fine-tuning or domain adaptation only after enough high-quality labelled examples and corrections exist.

## 8. Computer and Infrastructure Requirements

The computer requirements depend heavily on whether the system is using cloud AI APIs or running models locally. The prototype does not need expensive AI hardware because the vendor models do inference remotely. The local model pathway does require GPU planning because vision-language models are memory intensive, especially when processing high-resolution drawings.

| Stage | Computer class | Indicative specification | Why it fits |
|---|---|---|---|
| Prototype using third-party AI | Standard developer laptop or workstation | 16-32GB RAM, modern CPU, SSD, normal business network access | AI inference runs in vendor APIs. Local compute is mainly for the dashboard, PDF preprocessing, OCR helpers, image tiling, export generation, and testing. |
| Local model evaluation | High-end GPU workstation | 32GB+ GPU VRAM preferred, 64GB+ system RAM, fast NVMe storage | Enough for testing smaller or quantized vision-language models, comparing open-source models against vendor outputs, and building a private evaluation harness. |
| Serious local production inference | Workstation/server GPU class | 48-96GB GPU VRAM, preferably ECC VRAM where budget allows; 128GB+ system RAM; 2-4TB NVMe | Needed for higher-quality local VLMs, larger context windows, batch processing, and more stable service operation for confidential drawings. |
| Fine-tuning or model training | Multi-GPU server or secure rented GPU environment | Multiple high-VRAM GPUs, high-speed storage, dataset/versioning infrastructure, monitoring, backup, and access controls | Required only once enough labelled P&ID examples and correction data exist. Full training is a later-stage activity, not a prototype dependency. |

A practical recommendation is to avoid buying large training hardware for the first prototype. Use cloud AI for non-confidential validation, build the dashboard and annotation dataset, then purchase or rent GPU capacity once the team knows which local model size is needed. If local evaluation is required early, a 32GB GPU workstation is a reasonable starting point. For serious production inference, 48GB to 96GB VRAM is the safer planning range, with workstation GPUs and ECC memory preferred where reliability and governance justify the cost.

## 9. High-Level Architecture

The architecture should separate document handling, AI inference, review, export, and governance. This keeps the prototype fast to build while preserving a path to local models later.

1. Document intake: upload P&ID PDF/image, capture metadata, and confirm non-confidential status.
2. Preprocessing: render pages, normalise orientation, create page thumbnails, tile dense drawings, and run optional OCR.
3. AI extraction adapter: send page regions and prompts to the selected vendor or local model using the same request/response schema.
4. Extraction normalisation: convert model output into standard register rows and internal metadata.
5. Confidence and validation layer: calculate row-level confidence, flag missing fields, duplicates, unclear tags, and methane relevance uncertainty.
6. Human review interface: allow users to inspect evidence, correct fields, approve/reject rows, and add missing sources.
7. Export layer: generate XLSX/CSV using the current template columns and include approved rows only by default.
8. Learning loop: store approved rows, rejected rows, corrections, and low-confidence cases for future benchmark and training use.

## 10. Release Timeline

The timeline below assumes a small focused delivery team, timely access to example drawings, responsive pilot users, and no major procurement delay. The final release timeline depends most on accuracy expectations, availability of labelled examples, data governance approvals, and whether production must be cloud-assisted or fully private/local.

| Release stage | Time estimate | Main deliverables | Outcome |
|---|---|---|---|
| V0 prototype | 6-10 weeks | Upload non-confidential P&IDs, preprocess pages, run vendor AI extraction, produce register rows, show confidence/evidence, export XLSX/CSV. | Demonstrates whether AI-assisted extraction reduces manual effort and identifies the main accuracy gaps. |
| Review/export beta | 10-16 weeks | Human annotation interface, correction workflow, audit trail, validation rules, duplicate checks, template-compatible export, baseline accuracy metrics. | Usable with pilot users on example/non-confidential data and ready for structured feedback. |
| Production-ready cloud-assisted release | 24-32 weeks | Role-based access, operational logging, queueing, robust error handling, document storage controls, vendor governance, model benchmark suite, release documentation. | Can support controlled business workflows if data governance and third-party processing approvals are in place. |
| Production release with local/open-source pathway | 32-44 weeks | Private model evaluation, local inference service, open-source model benchmark, labelled dataset management, fallback routing, security hardening, production monitoring. | Reduces dependency on public AI APIs and supports confidential-data direction once accuracy and governance are proven. |

A realistic final release should be planned as a staged release rather than a single big launch. The team can deliver business value through the cloud-assisted prototype and beta while building the evidence base needed for a private model pathway. If confidential-data processing is mandatory for release, the schedule should lean toward the 32-44 week range rather than the 24-32 week range.

## 11. Success Criteria

- Users can upload example P&IDs and receive structured extraction rows within a practical review timeframe.
- Exports match the existing Excel template columns.
- Each extracted row has confidence information and enough evidence for a reviewer to validate it.
- Human reviewers can correct or add rows without leaving the dashboard workflow.
- The system reduces manual extraction effort compared with current workflows.
- The prototype produces measurable accuracy metrics for tags, DN size, source type, stream code, and methane relevance.
- Vendor outputs can be compared using the same benchmark set and evaluation criteria.
- No confidential drawings are sent to public third-party AI during the prototype.
- Corrections are captured in a form suitable for future local model evaluation or training.

## 12. Key Risks and Mitigations

| Risk | Why it matters | Mitigation |
|---|---|---|
| Confidentiality risk | Client drawings may contain sensitive plant, asset, safety, and process information. | Prototype must use only non-confidential examples. Production needs approved private deployment, enterprise data terms, or local/open-source inference. |
| Extraction accuracy risk | P&IDs contain dense symbols, small text, drawing revisions, legends, notes, and inconsistent standards. | Use human review, confidence scores, evidence regions, benchmark datasets, and continuous correction capture. |
| False confidence risk | AI can produce plausible but incorrect tags, line numbers, stream codes, or methane relevance. | Require row-level confidence, source evidence, uncertainty reasons, and mandatory approval before export is treated as final. |
| Vendor lock-in risk | A prototype built too tightly around one provider may be hard to migrate later. | Use a vendor-agnostic AI adapter, common JSON schema, and repeatable benchmark tests across providers and local models. |
| Data availability risk | A private model needs enough labelled examples, corrections, and representative drawing variations. | Treat user annotations as a strategic dataset from day one, with versioning and governance. |

## 13. Recommended Next Steps

1. Confirm the initial pilot dataset and mark each file as non-confidential or excluded.
2. Define the first extraction schema using the 14-column output template plus internal evidence/confidence metadata.
3. Build a thin prototype pipeline that can process one-page P&IDs through at least two vendor adapters.
4. Create a small gold-standard answer set manually reviewed by BV users.
5. Benchmark OpenAI, Anthropic, and Gemini against the same drawings and prompts.
6. Select the best prototype provider based on accuracy, confidence quality, cost, latency, and governance fit.
7. Build the human review and correction workflow.
8. Use corrections to create the first local/open-source model evaluation dataset.
9. Start local model trials only after the dashboard workflow and evaluation dataset are stable.

## 14. Assumptions

- The first prototype is an extraction and review dashboard, not a fully automated compliance approval system.
- The prototype uses non-confidential example data only.
- Human review remains mandatory for all prototype outputs.
- The document compares OpenAI, Anthropic, and Google evenly rather than selecting a single vendor before testing.
- The long-term target is a private/local model pathway for confidential production workflows.
- A final production release can be achieved faster if cloud-assisted processing is approved; a local/open-source production release will take longer because it requires model evaluation, infrastructure, and labelled data.

## 15. Source and Reference Appendix

| Source | Link | Relevance |
|---|---|---|
| OpenAI Images and Vision | https://developers.openai.com/api/docs/guides/images-vision | Vision-capable model inputs and image/PDF-page processing patterns. |
| OpenAI Structured Outputs | https://developers.openai.com/api/docs/guides/structured-outputs | JSON schema constrained extraction for repeatable register output. |
| Claude PDF Support | https://platform.claude.com/docs/en/build-with-claude/pdf-support | PDF visual analysis behavior, limits, and cost considerations. |
| Claude Vision | https://docs.claude.com/en/docs/build-with-claude/vision | Vision model limits and human verification guidance. |
| Gemini Document Understanding | https://ai.google.dev/gemini-api/docs/document-processing | Native PDF/document understanding and multimodal document processing. |
| Qwen3-VL Technical Report | https://arxiv.org/abs/2511.21631 | Open vision-language model family for local/private evaluation. |
| NVIDIA RTX PRO 6000 Blackwell | https://www.nvidia.com/en-us/products/workstations/professional-desktop-gpus/rtx-pro-6000/ | 96GB workstation GPU class for serious local inference. |
| NVIDIA RTX 6000 Ada | https://www.nvidia.com/en-us/products/workstations/rtx-6000/ | 48GB workstation GPU class for local model deployment/evaluation. |
| NVIDIA RTX 5090 | https://www.nvidia.com/en-us/geforce/graphics-cards/50-series/rtx-5090/ | 32GB high-end consumer GPU class for evaluation and prototyping. |
