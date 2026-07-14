import { normalizeConfidenceScore } from "./confidence.js";
import { validateCandidateSchema } from "./validation.js";

// candidates.js caps candidate generation at 220 per page (MAX_CANDIDATES). This default is set
// above that ceiling so candidates.js's cap is the only one that can ever bind; previously this
// defaulted to 160 (OpenAI) / 32 (NVIDIA) with no documented reason (single commit, no comment,
// no test) and silently dropped up to 37% of already-generated candidates before they ever reached
// the LLM. See CHANGELOG.md 2026-07-11 for the investigation and token-size evidence behind 250.
const DEFAULT_MAX_CANDIDATES = 250;

export async function validateCandidatesWithAI({
  candidates,
  page,
  provider = "openai",
  model,
  apiKey,
  baseUrl = "https://api.openai.com/v1",
  maxCandidates = DEFAULT_MAX_CANDIDATES
}) {
  if (provider === "nvidia") {
    return validateCandidatesWithNvidia({ candidates, page, model, apiKey, baseUrl, maxCandidates });
  }
  return validateCandidatesWithOpenAI({ candidates, page, model, apiKey, maxCandidates });
}

export async function validateCandidatesWithOpenAI({ candidates, page, model, apiKey, maxCandidates = DEFAULT_MAX_CANDIDATES }) {
  if (!apiKey) {
    return {
      skipped: true,
      reason: "OPENAI_API_KEY is not configured; OCR candidates were stored but not AI-validated.",
      results: [],
      candidatesSent: 0,
      candidatesDroppedByCap: 0
    };
  }

  const selected = candidates.slice(0, maxCandidates);
  const candidatesDroppedByCap = Math.max(0, candidates.length - selected.length);
  if (selected.length === 0) {
    return { skipped: false, reason: "", results: [], candidatesSent: 0, candidatesDroppedByCap };
  }
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      // temperature 0 is the strongest reproducibility lever the Responses API accepts for this model.
      // Without it the API defaults to 1.0 (very high variance): the same 190-candidate input returned
      // 119/210/176 results across three runs. temperature 0 tightens that to a ~159-180 band, but does
      // NOT make gpt-5.x bit-reproducible (backend batching/MoE effects), and the Responses API rejects
      // `seed` ("Unknown parameter") so that lever is unavailable. See CHANGELOG.md 2026-07-11. This is a
      // validation/classification task over fixed OCR candidates, so greedy decoding is what we want.
      temperature: 0,
      input: [{
        role: "user",
        content: [{
          type: "input_text",
          text: buildValidationPrompt(selected, page)
        }]
      }],
      text: {
        format: {
          type: "json_schema",
          name: "pid_candidate_validation",
          strict: true,
          schema: validationSchema
        }
      }
    })
  });

  const payload = await parseOpenAIResponse(response);
  if (!response.ok) {
    throw new Error(payload?.error?.message || `OpenAI returned HTTP ${response.status}`);
  }
  const text = payload.output_text || collectOutputText(payload);
  if (!text) throw new Error("OpenAI response did not include output_text.");
  const parsed = JSON.parse(text);
  const invalid = [];
  const valid = [];
  for (const item of parsed.results || []) {
    const schemaCheck = validateCandidateSchema(item);
    if (schemaCheck.ok) valid.push({ ...item, confidence: normalizeConfidenceScore(item.confidence) });
    else invalid.push({ item, reason: schemaCheck.reason });
  }
  if (invalid.length > 0) {
    const error = new Error(`OpenAI returned ${invalid.length} invalid candidate result(s).`);
    error.invalidResults = invalid;
    throw error;
  }
  const candidatesReturned = (parsed.results || []).length;
  return {
    skipped: false,
    reason: "",
    results: valid,
    candidatesSent: selected.length,
    candidatesDroppedByCap,
    candidatesUndercount: Math.max(0, selected.length - candidatesReturned),
    candidatesOvercount: Math.max(0, candidatesReturned - selected.length)
  };
}

// NVIDIA is still batched in groups of 8 (its request size sweet spot), but — unlike the previous
// behavior — it now loops through every batch of the full `selected` set instead of only ever
// slicing the first 32 candidates before batching began. See CHANGELOG.md 2026-07-11.
async function validateCandidatesWithNvidia({ candidates, page, model, apiKey, baseUrl, maxCandidates = DEFAULT_MAX_CANDIDATES }) {
  if (!apiKey) {
    return {
      skipped: true,
      reason: "NVIDIA_API_KEY is not configured; OCR candidates were stored but not NVIDIA-validated.",
      results: [],
      candidatesSent: 0,
      candidatesDroppedByCap: 0
    };
  }

  const selected = candidates.slice(0, maxCandidates);
  const candidatesDroppedByCap = Math.max(0, candidates.length - selected.length);
  if (selected.length === 0) {
    return { skipped: false, reason: "", results: [], candidatesSent: 0, candidatesDroppedByCap };
  }

  const batches = chunkCandidates(selected, 8);
  const results = [];
  const warnings = [];
  for (const batch of batches) {
    try {
      const batchResults = await validateNvidiaCandidateBatch({ candidates: batch, page, model, apiKey, baseUrl });
      if (batchResults.length !== batch.length) {
        warnings.push(`NVIDIA returned ${batchResults.length}/${batch.length} result(s) for one batch (model returned a different count than the candidates given).`);
      }
      results.push(...batchResults);
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
      if (isProviderTimeout(error) && batch.length > 1) {
        for (const single of batch) {
          try {
            results.push(...await validateNvidiaCandidateBatch({ candidates: [single], page, model, apiKey, baseUrl }));
          } catch (singleError) {
            warnings.push(singleError instanceof Error ? singleError.message : String(singleError));
          }
        }
      }
    }
  }
  if (results.length === 0 && warnings.length > 0) {
    return {
      skipped: true,
      reason: `NVIDIA validation unavailable after retries: ${dedupeWarnings(warnings).join(" | ")}`,
      results: [],
      candidatesSent: selected.length,
      candidatesDroppedByCap
    };
  }
  return {
    skipped: false,
    reason: warnings.length ? dedupeWarnings(warnings).join(" | ") : "",
    results,
    candidatesSent: selected.length,
    candidatesDroppedByCap,
    candidatesUndercount: Math.max(0, selected.length - results.length),
    candidatesOvercount: Math.max(0, results.length - selected.length)
  };
}

async function validateNvidiaCandidateBatch({ candidates, page, model, apiKey, baseUrl }) {
  const prompt = `${buildValidationPrompt(candidates, page)}

Return one JSON object only. Do not wrap it in Markdown. The object must have exactly this top-level shape:
{"results":[...candidate validation objects...]}`;

  const payload = await requestNvidiaChatCompletion({ baseUrl, apiKey, model, prompt });
  const text = collectChatText(payload);
  if (!text) throw new Error("NVIDIA response did not include message content.");
  const parsed = parseJsonObjectText(text, "NVIDIA");
  const invalid = [];
  const valid = [];
  for (const item of parsed.results || []) {
    const schemaCheck = validateCandidateSchema(item);
    if (schemaCheck.ok) valid.push({ ...item, confidence: normalizeConfidenceScore(item.confidence) });
    else invalid.push({ item, reason: schemaCheck.reason });
  }
  if (invalid.length > 0) {
    const error = new Error(`NVIDIA returned ${invalid.length} invalid candidate result(s).`);
    error.invalidResults = invalid;
    throw error;
  }
  return valid;
}

async function requestNvidiaChatCompletion({ baseUrl, apiKey, model, prompt }) {
  const endpoint = `${String(baseUrl || "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = Number(process.env.NVIDIA_REQUEST_TIMEOUT_MS || 45000);
  const body = {
    model,
    messages: [
      {
        role: "system",
        content: "You validate OCR-derived P&ID candidates and return strict JSON only."
      },
      {
        role: "user",
        content: prompt
      }
    ],
    temperature: 0.2,
    top_p: 0.95,
    max_tokens: 4096,
    extra_body: {
      chat_template_kwargs: { enable_thinking: false }
    },
    response_format: { type: "json_object" }
  };
  let response = await fetchWithRetry(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  }, 1, timeoutMs);
  let payload = await parseProviderResponse(response, "NVIDIA");

  if (!response.ok && JSON.stringify(payload).toLowerCase().includes("response_format")) {
    const { response_format: _responseFormat, ...fallbackBody } = body;
    response = await fetchWithRetry(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(fallbackBody)
    }, 1, timeoutMs);
    payload = await parseProviderResponse(response, "NVIDIA");
  }

  if (!response.ok) {
    throw new Error(payload?.error?.message || payload?.detail || `NVIDIA returned HTTP ${response.status}`);
  }
  return payload;
}

async function fetchWithRetry(url, options, retries = 2, timeoutMs = 45000) {
  let lastResponse = null;
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (![408, 429, 500, 502, 503, 504].includes(response.status)) return response;
      lastResponse = response;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }
    if (attempt < retries) {
      await delay(1200 * (attempt + 1));
    }
  }
  if (lastResponse) return lastResponse;
  throw new Error(lastError?.name === "AbortError" ? `NVIDIA request timed out after ${timeoutMs}ms` : lastError?.message || "NVIDIA request failed.");
}

const validationSchema = {
  type: "object",
  additionalProperties: false,
  required: ["results"],
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "documentId",
          "pageNumber",
          "sourceTileId",
          "category",
          "tag",
          "description",
          "bbox",
          "evidenceText",
          "confidence",
          "reasoningShort",
          "needsReview",
          "rejectedReason",
          "methaneRelevance",
          "methaneReasoning"
        ],
        properties: {
          id: { type: "string" },
          documentId: { type: "string" },
          pageNumber: { type: "number" },
          sourceTileId: { type: "string" },
          category: { type: "string", enum: ["equipment", "instrument", "valve", "pipeline", "annotation", "title_block", "unknown"] },
          tag: { type: "string" },
          description: { type: "string" },
          bbox: {
            type: "object",
            additionalProperties: false,
            required: ["x", "y", "width", "height"],
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" }
            }
          },
          evidenceText: { type: "string" },
          confidence: { type: "number" },
          reasoningShort: { type: "string" },
          needsReview: { type: "boolean" },
          rejectedReason: { type: "string" },
          // Enum values reused verbatim from Path A's schema (server/index.js) so the two extraction
          // paths stay consistent — do not add new methane-relevance categories here.
          methaneRelevance: { type: "string", enum: ["Likely methane", "Possible methane", "Unclear", "Not methane indicated"] },
          methaneReasoning: { type: "string" }
        }
      }
    }
  }
};

function buildValidationPrompt(candidates, page) {
  return `You are validating OCR-derived P&ID extraction candidates. Do not detect new items from scratch.

Use the supplied candidate text, grouped OCR text, symbol hints, page-region hints, bounding box, and nearby OCR text. Return strict JSON matching the schema.

Allowed categories: equipment, instrument, valve, pipeline, annotation, title_block, unknown.

Rules:
- Keep bbox in full rendered page pixel coordinates.
- Return one result for every supplied candidate id.
- Candidates may be single OCR boxes, grouped OCR fragments, stacked OCR tags, visual symbol hints, notes regions, or title block regions.
- Prefer groupedText/cleanedText when OCR split one tag across multiple boxes.
- For symbol candidates, only classify when nearbyText supports a readable tag or useful register item; otherwise reject with a reason.
- For notes/title-block candidates, extract only useful notes or drawing metadata and reject generic/noisy table text.
- Only classify a candidate when supplied OCR text, nearbyText, or region text supports it.
- Mark needsReview true for low confidence, uncertain category, weak text, or odd tag pattern.
- Confidence must be a 0-100 percentage score, not a 0-1 decimal.
- Put a short rejectedReason when the candidate should not become a register item.
- Do not hallucinate tags or values that are not present in candidate text, cleanedText, groupedText, or nearbyText.
- Assess methaneRelevance for every result using one of exactly these values: "Likely methane", "Possible methane", "Unclear", "Not methane indicated". Treat service/stream codes PG, NG, FG, CG, MG, RG, SG, and HC (visible in the candidate text or nearbyText) as possible methane indicators, but do not rely only on the code — use nearby notes, legends, and equipment context where visible. Use "Unclear" when there is no visible service-code or context evidence either way, and "Not methane indicated" only when the visible evidence points to a clearly non-methane service (e.g. water, air, instrument signal). Do not invent methane relevance that is not supported by the candidate text or nearbyText.
- Write methaneReasoning as a short sentence citing the specific visible evidence (service code, note, or equipment context) behind the methaneRelevance value; leave it as a brief "No methane-relevant evidence visible." when methaneRelevance is "Unclear".

Page metadata:
${JSON.stringify({
    documentId: page.documentId,
    pageNumber: page.pageNumber,
    imageWidth: page.imageWidth,
    imageHeight: page.imageHeight,
    dpi: page.dpi,
    rotation: page.rotation
  })}

Candidates:
${JSON.stringify(candidates.map((candidate) => ({
    id: candidate.id,
    documentId: candidate.documentId,
    pageNumber: candidate.pageNumber,
    sourceTileId: candidate.sourceTileId || "",
    sourceKind: candidate.sourceKind,
    candidateType: candidate.candidateType,
    text: candidate.text,
    cleanedText: candidate.cleanedText,
    groupedText: candidate.candidateType?.includes("group") || candidate.candidateType?.includes("stack") ? candidate.cleanedText : "",
    bbox: candidate.bbox,
    confidence: candidate.confidence,
    nearbyText: candidate.nearbyText,
    evidenceStrategy: candidate.evidenceStrategy
  })))}`;
}

async function parseOpenAIResponse(response) {
  const bodyText = await response.text();
  try {
    return bodyText ? JSON.parse(bodyText) : {};
  } catch {
    throw new Error(`OpenAI returned non-JSON response from /v1/responses: ${bodyText.slice(0, 200)}`);
  }
}

async function parseProviderResponse(response, providerName) {
  const bodyText = await response.text();
  try {
    return bodyText ? JSON.parse(bodyText) : {};
  } catch {
    throw new Error(`${providerName} returned non-JSON response: ${bodyText.slice(0, 200)}`);
  }
}

function collectOutputText(payload) {
  const chunks = [];
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) chunks.push(content.text);
    }
  }
  return chunks.join("\n");
}

function collectChatText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) {
    return content.map((part) => part?.text || part?.content || "").join("\n");
  }
  return String(content || "");
}

function chunkCandidates(candidates, size) {
  const chunks = [];
  for (let index = 0; index < candidates.length; index += size) {
    chunks.push(candidates.slice(index, index + size));
  }
  return chunks;
}

function isProviderTimeout(error) {
  return /(?:408|429|500|502|503|504|timeout|temporar|rate)/i.test(error instanceof Error ? error.message : String(error));
}

function dedupeWarnings(warnings) {
  return [...new Set(warnings)].slice(0, 5);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonObjectText(text, providerName) {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // Fall through to the clearer error below.
      }
    }
    throw new Error(`${providerName} returned text that was not valid JSON.`);
  }
}
