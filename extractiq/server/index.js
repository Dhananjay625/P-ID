import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";
import { getDb, getDocument, getOverlays, getPages, getValidatedExtractions, insertProcessingLog, insertReviewAction, insertValidatedExtraction, makeId, updateReviewStatus, upsertDocument } from "./lib/storage.js";
import { MAX_REVIEW_RUNS, REVIEW_MODE_RUNS, mapReviewItemToLegacyRow, processDocument, resolveDocumentFullPath } from "./lib/pipeline.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");
const sampleDir = path.resolve(appRoot, process.env.DOCUMENT_LIBRARY_DIR || "document-library");
const port = Number(process.env.PORT || 5174);
const model = process.env.OPENAI_MODEL || "gpt-5.4-mini";
const highAccuracyModel = process.env.OPENAI_HIGH_ACCURACY_MODEL || "gpt-5.5";
const nvidiaModel = process.env.NVIDIA_MODEL || "nvidia/nemotron-3-ultra-550b-a55b";
const nvidiaBaseUrl = process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1";
const db = getDb(appRoot);
const auditPassEnabled = !isEnvFalse(process.env.OPENAI_EXTRACTION_AUDIT_PASS);
const contextFilesEnabled = !isEnvTrue(process.env.OPENAI_CONTEXT_FILES_DISABLED);
const app = express();
const upload = multer({ storage: multer.memoryStorage() });

const REQUIRED_CONTEXT_FILES = [
  {
    label: "Authoritative P&ID reading guide",
    path: path.resolve(appRoot, "llm-lab/context/Kimray How to Read an Oil & Gas P&ID Reference Guide.pdf"),
    filename: "Kimray How to Read an Oil & Gas P&ID Reference Guide.pdf",
    mimeType: "application/pdf",
    priority: "highest"
  },
  {
    label: "Project P&ID and PFD components context",
    path: path.resolve(appRoot, "document-library/Context/P&ID PFD Components.docx"),
    filename: "P&ID PFD Components.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    priority: "project"
  },
  {
    label: "Project extraction exclusions and requests",
    path: path.resolve(appRoot, "document-library/Context/Improve AI P&ID - exclusions and requests.docx"),
    filename: "Improve AI P&ID - exclusions and requests.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    priority: "project"
  }
];
const contextFileCache = new Map();

const EXPORT_COLUMNS = [
  "Plant",
  "Process",
  "P&ID",
  "Document title",
  "Reference equipment",
  "Source type",
  "Progressive n°",
  "Source subtype",
  "Tag",
  "DN (mm)",
  "Insulation",
  "Indication of accessibility",
  "Stream phase",
  "Stream code"
];

const extractionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["documentSummary", "rows", "warnings"],
  properties: {
    documentSummary: {
      type: "object",
      additionalProperties: false,
      required: ["documentTitle", "drawingNumber", "pageNumber", "overallConfidence", "notes"],
      properties: {
        documentTitle: { type: "string" },
        drawingNumber: { type: "string" },
        pageNumber: { type: "number" },
        overallConfidence: { type: "number" },
        notes: { type: "string" }
      }
    },
    warnings: {
      type: "array",
      items: { type: "string" }
    },
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "plant",
          "process",
          "pid",
          "documentTitle",
          "referenceEquipment",
          "sourceType",
          "progressiveNumber",
          "sourceSubtype",
          "tag",
          "dnMm",
          "insulation",
          "accessibility",
          "streamPhase",
          "streamCode",
          "confidenceScore",
          "confidenceBand",
          "sourcePage",
          "evidenceText",
          "drawingRegion",
          "boundingBox",
          "methaneRelevance",
          "methaneReasoning",
          "uncertaintyReason"
        ],
        properties: {
          plant: { type: "string" },
          process: { type: "string" },
          pid: { type: "string" },
          documentTitle: { type: "string" },
          referenceEquipment: { type: "string" },
          sourceType: { type: "string" },
          progressiveNumber: { type: "string" },
          sourceSubtype: { type: "string" },
          tag: { type: "string" },
          dnMm: { type: "string" },
          insulation: { type: "string" },
          accessibility: { type: "string" },
          streamPhase: { type: "string" },
          streamCode: { type: "string" },
          confidenceScore: { type: "number" },
          confidenceBand: { type: "string", enum: ["High", "Medium", "Low"] },
          sourcePage: { type: "number" },
          evidenceText: { type: "string" },
          drawingRegion: { type: "string" },
          boundingBox: {
            description: "Approximate evidence location on the full rendered page image, using normalized percentages from 0 to 100. Use null only when no visible evidence location can be identified.",
            anyOf: [
              {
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
              { type: "null" }
            ]
          },
          methaneRelevance: { type: "string", enum: ["Likely methane", "Possible methane", "Unclear", "Not methane indicated"] },
          methaneReasoning: { type: "string" },
          uncertaintyReason: { type: "string" }
        }
      }
    }
  }
};

app.use(express.json({ limit: "80mb" }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowedLocalOrigin =
    origin &&
    /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin);

  if (allowedLocalOrigin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else {
    res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:5173");
  }
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    mode: process.env.OPENAI_API_KEY ? "OpenAI live" : process.env.NVIDIA_API_KEY ? "NVIDIA NIM" : "Demo fallback",
    model,
    highAccuracyModel,
    nvidiaModel,
    nvidiaConfigured: Boolean(process.env.NVIDIA_API_KEY),
    aiProviders: [
      { id: "openai", label: "OpenAI", model },
      { id: "openai-high", label: "OpenAI high precision", model: highAccuracyModel },
      { id: "nvidia", label: "NVIDIA NIM", model: nvidiaModel, configured: Boolean(process.env.NVIDIA_API_KEY) }
    ],
    exportColumns: EXPORT_COLUMNS
  });
});

app.get("/api/samples", (_req, res) => {
  const files = fs.existsSync(sampleDir)
    ? fs.readdirSync(sampleDir)
        .filter((name) => name.toLowerCase().endsWith(".pdf"))
        .map((name) => {
          const fullPath = path.join(sampleDir, name);
          const stat = fs.statSync(fullPath);
          return {
            name,
            size: stat.size,
            url: `/api/samples/${encodeURIComponent(name)}`
          };
        })
    : [];
  res.json({ files });
});

app.get("/api/samples/:name", (req, res) => {
  const safeName = path.basename(req.params.name);
  const fullPath = path.join(sampleDir, safeName);
  if (!fullPath.startsWith(sampleDir) || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: "Sample file not found." });
    return;
  }
  res.sendFile(fullPath);
});

app.get("/api/documents", (_req, res) => {
  fs.mkdirSync(sampleDir, { recursive: true });
  res.json({
    root: path.basename(sampleDir),
    tree: readDocumentDirectory(sampleDir, "")
  });
});

app.post("/api/documents/folders", (req, res) => {
  const { parentPath = "", name = "" } = req.body || {};
  const folderName = sanitizeFolderName(name);
  if (!folderName) {
    res.status(400).json({ error: "Folder name is required." });
    return;
  }

  try {
    const parentFullPath = resolveDocumentPath(parentPath);
    fs.mkdirSync(parentFullPath, { recursive: true });
    const folderFullPath = path.join(parentFullPath, folderName);
    if (!folderFullPath.startsWith(sampleDir)) {
      res.status(400).json({ error: "Invalid folder path." });
      return;
    }
    fs.mkdirSync(folderFullPath, { recursive: true });
    res.status(201).json({ ok: true, path: toDocumentPath(folderFullPath) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not create folder." });
  }
});

app.post("/api/documents/upload", upload.array("files"), (req, res) => {
  const targetPath = String(req.body?.targetPath || "");
  const files = req.files || [];
  if (files.length === 0) {
    res.status(400).json({ error: "At least one file is required." });
    return;
  }

  try {
    const targetFullPath = resolveDocumentPath(targetPath);
    fs.mkdirSync(targetFullPath, { recursive: true });
    const saved = files.map((file) => {
      const fileName = sanitizeFileName(file.originalname);
      const fullPath = nextAvailableFilePath(targetFullPath, fileName);
      fs.writeFileSync(fullPath, file.buffer);
      const document = upsertDocument(db, {
        name: path.basename(fullPath),
        path: toDocumentPath(fullPath),
        size: file.size,
        mimeType: file.mimetype || getMimeType(file.originalname),
        status: "uploaded"
      });
      insertProcessingLog(db, {
        documentId: document.id,
        stage: "upload",
        message: "Document uploaded to local library.",
        details: { path: document.path, size: file.size }
      });
      return {
        id: document.id,
        name: path.basename(fullPath),
        path: toDocumentPath(fullPath),
        size: file.size,
        mimeType: file.mimetype || getMimeType(file.originalname)
      };
    });
    res.status(201).json({ ok: true, files: saved });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not upload files." });
  }
});

app.post("/api/documents/move", (req, res) => {
  const { sourcePath = "", targetParentPath = "" } = req.body || {};
  try {
    const sourceFullPath = resolveDocumentPath(sourcePath);
    const targetParentFullPath = resolveDocumentPath(targetParentPath);
    if (!sourcePath || !fs.existsSync(sourceFullPath)) {
      res.status(404).json({ error: "Document item not found." });
      return;
    }
    if (!fs.existsSync(targetParentFullPath) || !fs.statSync(targetParentFullPath).isDirectory()) {
      res.status(400).json({ error: "Target folder not found." });
      return;
    }
    if (sourceFullPath === sampleDir) {
      res.status(400).json({ error: "The root folder cannot be moved." });
      return;
    }
    if (fs.statSync(sourceFullPath).isDirectory() && isSameOrChildPath(targetParentFullPath, sourceFullPath)) {
      res.status(400).json({ error: "A folder cannot be moved into itself or one of its subfolders." });
      return;
    }

    const targetFullPath = nextAvailableEntryPath(targetParentFullPath, path.basename(sourceFullPath));
    fs.renameSync(sourceFullPath, targetFullPath);
    res.json({ ok: true, path: toDocumentPath(targetFullPath) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not move document item." });
  }
});

app.patch("/api/documents/rename", (req, res) => {
  const { path: itemPath = "", name = "" } = req.body || {};
  const nextName = sanitizePathName(name);
  if (!nextName) {
    res.status(400).json({ error: "A new name is required." });
    return;
  }

  try {
    const sourceFullPath = resolveDocumentPath(itemPath);
    if (!itemPath || !fs.existsSync(sourceFullPath)) {
      res.status(404).json({ error: "Document item not found." });
      return;
    }
    if (sourceFullPath === sampleDir) {
      res.status(400).json({ error: "The root folder cannot be renamed." });
      return;
    }
    const safeName = fs.statSync(sourceFullPath).isDirectory()
      ? sanitizeFolderName(nextName)
      : sanitizeFileName(nextName);
    if (!safeName) {
      res.status(400).json({ error: "A valid new name is required." });
      return;
    }
    const targetFullPath = nextAvailableEntryPath(path.dirname(sourceFullPath), safeName);
    fs.renameSync(sourceFullPath, targetFullPath);
    res.json({ ok: true, path: toDocumentPath(targetFullPath) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not rename document item." });
  }
});

app.delete("/api/documents", (req, res) => {
  const itemPath = String(req.query.path || "");
  try {
    const fullPath = resolveDocumentPath(itemPath);
    if (!itemPath || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: "Document item not found." });
      return;
    }
    if (fullPath === sampleDir) {
      res.status(400).json({ error: "The root folder cannot be removed." });
      return;
    }
    fs.rmSync(fullPath, { recursive: true, force: false });
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not remove document item." });
  }
});

app.get("/api/documents/file", (req, res) => {
  try {
    const fullPath = resolveDocumentPath(String(req.query.path || ""));
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.status(404).json({ error: "Document file not found." });
      return;
    }
    res.type(getMimeType(fullPath));
    res.sendFile(fullPath);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid document path." });
  }
});

app.post("/api/extract", async (req, res) => {
  const { documentName, pageNumber, extractionMode, accuracyMode, requestedModel, images, qaLearningSummary } = req.body || {};
  if (!Array.isArray(images) || images.length === 0) {
    res.status(400).json({ error: "At least one rendered page image is required." });
    return;
  }

  // FAIL LOUDLY. This used to answer HTTP 200 with buildDemoExtraction() — canned, fabricated
  // rows — whenever OPENAI_API_KEY was absent. The only signal was a small "Demo fallback" chip
  // in the UI, and both live callers (runExtraction's upload branch and runSnapshotBatchRescan)
  // pushed those rows straight into the register, where they are indistinguishable from real
  // extractions and can be reviewed, approved and exported. Fabricated data served on a SUCCESS
  // status is the worst failure mode this system has: it does not look like a failure at all.
  //
  // Both callers already branch on `!response.ok` and surface `detail`, so an error status
  // reaches the existing error UI with no client change.
  if (!process.env.OPENAI_API_KEY) {
    res.status(503).json({
      error: "Extraction is not configured.",
      code: "OPENAI_KEY_MISSING",
      detail: "OPENAI_API_KEY is not set, so no extraction can be performed. Set it in .env and restart the server. (The demo fallback that previously returned fabricated rows here has been removed — it served fake data on a success status.)"
    });
    return;
  }

  try {
    const result = await extractWithOpenAI({
      documentName: String(documentName || "Uploaded P&ID"),
      pageNumber: Number(pageNumber || 1),
      extractionMode: String(extractionMode || "full-page"),
      accuracyMode: String(accuracyMode || "standard"),
      requestedModel: String(requestedModel || ""),
      qaLearningSummary: String(qaLearningSummary || ""),
      images
    });
    res.json({ mode: "OpenAI live", model: result.modelUsed || model, result });
  } catch (error) {
    console.error(error);
    res.status(502).json({
      error: "OpenAI extraction failed.",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
});

app.post("/api/documents/:id/process", async (req, res) => {
  const document = getDocument(db, req.params.id);
  if (!document) {
    res.status(404).json({ error: "Document not found." });
    return;
  }

  try {
    const documentFullPath = resolveDocumentFullPath(appRoot, sampleDir, document);
    if (!fs.existsSync(documentFullPath)) {
      res.status(404).json({ error: "Document file not found on disk." });
      return;
    }
    const aiSelection = resolveAiSelection(req.body);
    // ENFORCED, not conventional: this route NEVER forwards a run count. Multi-run review
    // is N x the LLM spend per document, so it must be impossible to switch on from the
    // normal extraction path — a client cannot reach it by adding `reviewRuns` to the body,
    // because the field is not read here at all. processDocument's own default is 1.
    // The ONLY way to run more than one validation pass is POST /:id/review-runs below.
    const payload = await processDocument({
      appRoot,
      db,
      documentId: document.id,
      documentFullPath,
      aiProvider: aiSelection.provider,
      model: aiSelection.model,
      apiKey: aiSelection.apiKey,
      baseUrl: aiSelection.baseUrl
    });
    res.json({ mode: aiSelection.mode, aiProvider: aiSelection.provider, model: aiSelection.model, ...payload });
  } catch (error) {
    console.error(error);
    res.status(error?.code === "PADDLEOCR_MISSING" ? 424 : 500).json({
      error: "OCR-first processing failed.",
      code: error?.code || "PROCESSING_FAILED",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
});

// Reviewer-invoked multi-run review. Re-validates one document N times and compiles the
// runs into an agreement-scored register (server/lib/stages/reviewCompiler.js).
//
// This is a DELIBERATE, EXPLICIT, PAID action — N runs cost N x the validation spend — so
// it lives on its own route rather than as a flag on /process. Three guards, all enforced
// here rather than trusted to callers:
//   1. It is a separate endpoint. /process cannot be coaxed into multi-run (see above).
//   2. `runs` must be >= 2 and is hard-capped at MAX_REVIEW_RUNS. Asking for 1 run is
//      rejected outright, pointing the caller at /process — so this route can never be
//      quietly adopted as a drop-in replacement that becomes the default path.
//   3. The cost must be acknowledged explicitly (`acknowledgeCost: true`). A UI that
//      forgets to ask the reviewer cannot spend N x the money by accident.
// There is no env var or config default that can turn any of this on fleet-wide.
app.post("/api/documents/:id/review-runs", async (req, res) => {
  const document = getDocument(db, req.params.id);
  if (!document) {
    res.status(404).json({ error: "Document not found." });
    return;
  }

  const requestedRuns = Number(req.body?.runs ?? REVIEW_MODE_RUNS);
  if (!Number.isInteger(requestedRuns) || requestedRuns < 2) {
    res.status(400).json({
      error: "Multi-run review needs at least 2 runs. For a normal single-run extraction, use POST /api/documents/:id/process.",
      code: "REVIEW_RUNS_TOO_FEW"
    });
    return;
  }
  if (requestedRuns > MAX_REVIEW_RUNS) {
    res.status(400).json({
      error: `Multi-run review is capped at ${MAX_REVIEW_RUNS} runs; ${requestedRuns} was requested. Each run is a full LLM validation call.`,
      code: "REVIEW_RUNS_OVER_CAP"
    });
    return;
  }
  if (req.body?.acknowledgeCost !== true) {
    res.status(400).json({
      error: `This runs LLM validation ${requestedRuns} times on this document — roughly ${requestedRuns}x the usual API cost. Re-send with acknowledgeCost: true to proceed.`,
      code: "REVIEW_COST_NOT_ACKNOWLEDGED",
      runs: requestedRuns
    });
    return;
  }

  try {
    const documentFullPath = resolveDocumentFullPath(appRoot, sampleDir, document);
    if (!fs.existsSync(documentFullPath)) {
      res.status(404).json({ error: "Document file not found on disk." });
      return;
    }
    const aiSelection = resolveAiSelection(req.body);
    const payload = await processDocument({
      appRoot,
      db,
      documentId: document.id,
      documentFullPath,
      aiProvider: aiSelection.provider,
      model: aiSelection.model,
      apiKey: aiSelection.apiKey,
      baseUrl: aiSelection.baseUrl,
      reviewRuns: requestedRuns
    });
    res.json({ mode: aiSelection.mode, aiProvider: aiSelection.provider, model: aiSelection.model, ...payload });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      error: "Multi-run review failed.",
      code: error?.code || "REVIEW_RUNS_FAILED",
      detail: error instanceof Error ? error.message : String(error)
    });
  }
});

function resolveAiSelection(body = {}) {
  const requestedProvider = String(body?.aiProvider || "").toLowerCase();
  const requestedModel = String(body?.requestedModel || "");
  if (requestedProvider === "nvidia" || requestedModel === nvidiaModel) {
    return {
      provider: "nvidia",
      mode: process.env.NVIDIA_API_KEY ? "NVIDIA NIM" : "OCR only",
      model: nvidiaModel,
      apiKey: process.env.NVIDIA_API_KEY || "",
      baseUrl: nvidiaBaseUrl
    };
  }

  const selectedModel = requestedModel && new Set([model, highAccuracyModel]).has(requestedModel)
    ? requestedModel
    : String(body?.accuracyMode || "") === "high"
      ? highAccuracyModel
      : model;
  return {
    provider: "openai",
    mode: process.env.OPENAI_API_KEY ? "OpenAI live" : "OCR only",
    model: selectedModel,
    apiKey: process.env.OPENAI_API_KEY || "",
    baseUrl: "https://api.openai.com/v1"
  };
}

app.get("/api/documents/:id/pages/:pageNumber/overlays", (req, res) => {
  const document = getDocument(db, req.params.id);
  if (!document) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  res.json(getOverlays(db, document.id, Number(req.params.pageNumber || 1)));
});

// Stored validated rows for a document (all pages), shaped exactly like /process's `result.rows`
// so the client can repopulate the review register when a previously-processed document is re-opened
// — without re-running the paid pipeline. This is what closes the "open a doc, see 0 rows" gap: the
// rows always existed in the DB; the client just never loaded them on select.
app.get("/api/documents/:id/rows", (req, res) => {
  const document = getDocument(db, req.params.id);
  if (!document) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  const pageByNumber = new Map(getPages(db, document.id).map((page) => [Number(page.pageNumber), page]));
  const rows = getValidatedExtractions(db, document.id)
    .map((row) => mapReviewItemToLegacyRow(row, pageByNumber.get(Number(row.pageNumber))));
  res.json({ rows });
});

app.patch("/api/extractions/:id/review", (req, res) => {
  const { documentId, reviewStatus, tag, category, bbox, rejectedReason } = req.body || {};
  if (!documentId) {
    res.status(400).json({ error: "documentId is required." });
    return;
  }
  const updated = updateReviewStatus(db, req.params.id, String(documentId), {
    reviewStatus,
    tag,
    category,
    bbox,
    rejectedReason
  });
  if (!updated) {
    res.status(404).json({ error: "Extraction not found." });
    return;
  }
  res.json({ ok: true });
});

app.post("/api/extractions/manual", (req, res) => {
  const { documentId, pageNumber = 1, category = "unknown", tag = "", description = "", bbox = null, evidenceText = "Manually added by reviewer." } = req.body || {};
  const document = getDocument(db, String(documentId || ""));
  if (!document) {
    res.status(404).json({ error: "Document not found." });
    return;
  }
  const item = {
    id: makeId("manual"),
    aiResultId: null,
    documentId: document.id,
    pageNumber: Number(pageNumber || 1),
    sourceTileIds: [],
    category,
    tag,
    description,
    bbox: bbox || { x: 0, y: 0, width: 0, height: 0 },
    evidenceText,
    confidence: 100,
    reviewStatus: "corrected",
    rejectedReason: ""
  };
  insertValidatedExtraction(db, item);
  insertReviewAction(db, {
    id: makeId("review"),
    extractionId: item.id,
    documentId: document.id,
    action: "manual_add",
    patch: item
  });
  const page = getOverlays(db, document.id, item.pageNumber).page;
  res.status(201).json({ ok: true, row: mapReviewItemToLegacyRow(item, page) });
});

app.post("/api/extractions/merge", (req, res) => {
  const { documentId, keepId, mergeIds = [] } = req.body || {};
  if (!documentId || !keepId || !Array.isArray(mergeIds) || mergeIds.length === 0) {
    res.status(400).json({ error: "documentId, keepId, and mergeIds are required." });
    return;
  }
  const ids = mergeIds.filter((id) => id && id !== keepId);
  if (ids.length === 0) {
    res.status(400).json({ error: "mergeIds must include at least one id different from keepId." });
    return;
  }
  const tx = db.transaction(() => {
    db.prepare("UPDATE validated_extractions SET review_status = 'rejected', rejected_reason = 'Merged into duplicate review item', updated_at = CURRENT_TIMESTAMP WHERE document_id = ? AND id IN (" + ids.map(() => "?").join(",") + ")").run(documentId, ...ids);
    db.prepare("UPDATE validated_extractions SET updated_at = CURRENT_TIMESTAMP WHERE document_id = ? AND id = ?").run(documentId, keepId);
    insertReviewAction(db, {
      id: makeId("review"),
      extractionId: keepId,
      documentId,
      action: "merge_duplicates",
      patch: { keepId, mergeIds: ids }
    });
  });
  tx();
  res.json({ ok: true });
});

async function extractWithOpenAI({ documentName, pageNumber, extractionMode, accuracyMode, requestedModel, images, qaLearningSummary }) {
  const allowedModels = new Set([model, highAccuracyModel]);
  const selectedModel = allowedModels.has(requestedModel) ? requestedModel : accuracyMode === "high" ? highAccuracyModel : model;
  try {
    return await requestOpenAIExtraction({ documentName, pageNumber, extractionMode, accuracyMode, images, selectedModel, qaLearningSummary });
  } catch (error) {
    if (accuracyMode === "high" && selectedModel !== model) {
      console.warn(`High accuracy model ${selectedModel} failed; retrying with ${model}.`, error);
      const result = await requestOpenAIExtraction({ documentName, pageNumber, extractionMode, accuracyMode, images, selectedModel: model, qaLearningSummary });
      result.warnings = [
        ...(result.warnings || []),
        `High accuracy model ${selectedModel} was unavailable, so extraction retried with ${model}.`
      ];
      return result;
    }
    throw error;
  }
}

async function requestOpenAIExtraction({ documentName, pageNumber, extractionMode, accuracyMode, images, selectedModel, qaLearningSummary }) {
  const maxImages = extractionMode === "snapshot-batch-rescan" ? 12 : accuracyMode === "high" ? 10 : 4;
  const contextBlocks = getContextFileContentBlocks();
  const firstPassPrompt = buildExtractionPrompt({ documentName, pageNumber, extractionMode, accuracyMode, images, qaLearningSummary });
  const firstPass = await requestOpenAIExtractionPass({
    selectedModel,
    prompt: firstPassPrompt,
    images,
    maxImages,
    contextBlocks
  });

  let merged = normalizeExtraction(firstPass, pageNumber);
  if (auditPassEnabled) {
    try {
      const auditPrompt = buildAuditPrompt({
        documentName,
        pageNumber,
        extractionMode,
        accuracyMode,
        images,
        qaLearningSummary,
        firstPassResult: firstPass
      });
      const auditPass = await requestOpenAIExtractionPass({
        selectedModel,
        prompt: auditPrompt,
        images,
        maxImages,
        contextBlocks
      });
      merged = mergeExtractionResults(merged, normalizeExtraction(auditPass, pageNumber), pageNumber);
    } catch (error) {
      merged.warnings = [
        ...(merged.warnings || []),
        `Second-pass audit failed, so first-pass extraction was returned: ${error instanceof Error ? error.message : String(error)}`
      ];
    }
  }

  return {
    ...merged,
    modelUsed: selectedModel
  };
}

async function requestOpenAIExtractionPass({ selectedModel, prompt, images, maxImages, contextBlocks }) {
  const content = [
    ...contextBlocks,
    {
      type: "input_text",
      text: prompt
    },
    ...images.slice(0, maxImages).map((image) => ({
      type: "input_image",
      image_url: image.dataUrl,
      detail: "high"
    }))
  ];

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: selectedModel,
      input: [
        {
          role: "user",
          content
        }
      ],
      text: {
        format: {
          type: "json_schema",
          name: "pid_extraction",
          strict: true,
          schema: extractionSchema
        }
      }
    })
  });

  const payload = await parseOpenAIResponse(response);
  if (!response.ok) {
    throw new Error(payload?.error?.message || `OpenAI returned HTTP ${response.status}`);
  }

  const text = payload.output_text || collectOutputText(payload);
  if (!text) {
    throw new Error("OpenAI response did not include output_text.");
  }
  const parsed = JSON.parse(text);
  return parsed;
}

async function parseOpenAIResponse(response) {
  const bodyText = await response.text();
  const contentType = response.headers.get("content-type") || "";
  try {
    return bodyText ? JSON.parse(bodyText) : {};
  } catch {
    const preview = bodyText.replace(/\s+/g, " ").slice(0, 180);
    const bodyKind = contentType.includes("text/html") || bodyText.trimStart().startsWith("<")
      ? "HTML"
      : "non-JSON";
    throw new Error(
      `OpenAI returned ${bodyKind} instead of JSON from /v1/responses ` +
      `(HTTP ${response.status}${contentType ? `, ${contentType}` : ""}). ` +
      `${preview ? `Response preview: ${preview}` : "No response body."}`
    );
  }
}

function collectOutputText(payload) {
  const chunks = [];
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) {
        chunks.push(content.text);
      }
    }
  }
  return chunks.join("\n");
}

function getContextFileContentBlocks() {
  if (!contextFilesEnabled) return [];
  return REQUIRED_CONTEXT_FILES.map((contextFile) => {
    const cached = contextFileCache.get(contextFile.path);
    if (cached) return cached;
    if (!fs.existsSync(contextFile.path)) {
      throw new Error(`Required OpenAI context file is missing: ${contextFile.path}`);
    }
    const base64 = fs.readFileSync(contextFile.path).toString("base64");
    const block = {
      type: "input_file",
      filename: contextFile.filename,
      file_data: `data:${contextFile.mimeType};base64,${base64}`
    };
    contextFileCache.set(contextFile.path, block);
    return block;
  });
}

function buildContextFileInstructions() {
  if (!contextFilesEnabled) {
    return "Mandatory reference files are disabled by OPENAI_CONTEXT_FILES_DISABLED. Use only the prompt and supplied drawing images.";
  }
  return `Mandatory reference files are attached to this request:
1. Kimray How to Read an Oil & Gas P&ID Reference Guide.pdf — highest-priority/authoritative context for interpreting P&ID symbols, line conventions, equipment, valves, instruments, tags, drawing layout, and oil and gas process notation.
2. P&ID PFD Components.docx — project context for component classes, terminology, and P&ID/PFD distinctions.
3. Improve AI P&ID - exclusions and requests.docx — ExtractIQ-specific inclusion, exclusion, and output expectations.

Use the Kimray guide as the holy-grail P&ID reading reference, but still return only rows supported by visible evidence in the supplied drawing images. Use the DOCX files to fill classification gaps and avoid known false positives.`;
}

function buildExtractionPrompt({ documentName, pageNumber, extractionMode, accuracyMode, images, qaLearningSummary }) {
  const isRegionRescan = extractionMode === "region-rescan";
  const isSnapshotBatchRescan = extractionMode === "snapshot-batch-rescan";
  const imageMap = (images || [])
    .map((image, index) => {
      const bounds = image.bounds || { x: 0, y: 0, width: 100, height: 100 };
      return `${index + 1}. ${image.label || `image-${index + 1}`} (${image.kind || "page"}): full-page bounds x=${round(bounds.x)}, y=${round(bounds.y)}, width=${round(bounds.width)}, height=${round(bounds.height)}`;
    })
    .join("\n");

  return `
You are extracting LDAR and P&ID register data from a non-confidential Process and Instrumentation Diagram example.

Document: ${documentName}
Page: ${pageNumber}
Image mode: ${extractionMode}
Accuracy mode: ${accuracyMode}

${buildContextFileInstructions()}

Images supplied:
${imageMap}

If high precision images are supplied, use the full-page image for overall context and the tile images as zoomed evidence windows. Tile bounds tell you where each crop sits on the full page. All returned boundingBox coordinates must still be full-page normalized percentages from 0 to 100.

${qaLearningSummary ? `Reviewer QA learning context from previous work on this document/page:
${String(qaLearningSummary).slice(0, 1800)}

Use this as correction guidance: inspect previously missed regions more carefully, follow reviewer field corrections, and avoid repeating rejected false-positive patterns. Do not invent rows only because the trail mentions a correction.
` : ""}

${isRegionRescan || isSnapshotBatchRescan ? `Reviewer-selected snapshot rescan instructions:
- Images marked as "region" are high-detail reviewer snapshots. Treat them as the primary evidence windows.
- Use the full-page image only for drawing context, title/page metadata, nearby equipment names, and line continuity.
- Return only rows whose strongest visible evidence is inside one of the reviewer-selected region bounds.
- Do not repeat page-level metadata rows or candidates that are only supported outside the selected region.
- Be more granular than the full-page pass inside selected regions: split visible valve symbols, instrument bubbles, line labels, drain/vent labels, equipment tags, and dense clusters when the evidence is readable.
- Bounding boxes must still be normalized to the full rendered page, not to the cropped region. Use each supplied region bound to convert crop-local evidence back to full-page x/y/width/height.
- In evidenceText, mention which snapshot/region label supports the row when possible.
` : ""}

Domain context from the project reference material:
- A P&ID is a detailed two-dimensional process engineering drawing showing equipment, piping, valves, instrumentation, control loops, flow direction, line identifiers, and interconnections.
- A PFD is usually higher-level and less detailed; do not treat a PFD-style overview as complete valve/instrument evidence unless the visible drawing actually contains those details.
- P&IDs commonly include unit/section name, P&ID number, drawing title, equipment symbols/numbers, pipe size, line number, service/stream code, material/specification, insulation, valve position, instrumentation signals, flow direction, drawing links, notes, and revision/title block information.
- P&IDs do not represent real physical distances. They may omit field sources, manual valves, fittings, drains/vents, or instrumentation. They may also be out of date. Treat absence from the drawing as "not visible", not proof that a component does not exist.
- Similar symbols vary by client, industry, and drafting standard. Use nearby labels, legends, notes, equipment lists, and line labels to support classification.
- LDAR-relevant extraction should focus on potential emission sources: valves, instruments, flanges/fittings, drains/vents, equipment connections, and methane-bearing process or fuel gas lines.
- Line labels often encode size, service, sequence, and material/specification. For example, a pattern like "6 in - PG - 117 - GE - 2" can indicate nominal pipe size, service code, sequence number, and material/specification.

Scan the drawing systematically:
1. Scan grid-by-grid across the entire image and every supplied tile, including notes, legends, title block, line labels, and dense symbol clusters.
2. Identify tag numbers, line labels, stream/service codes, equipment numbers, drain/vent labels, pump/vessel/heater identifiers, valves, instruments, headers, tie-ins, and visible source symbols first.
3. For each visible candidate, determine component/source type, subtype, DN size, stream phase, stream code, reference equipment, and evidence text.
4. Prioritise complete coverage. Return every clearly visible LDAR/P&ID source candidate, not only the largest or most obvious items.
5. Prioritise LDAR/methane-relevant lines and sources. Treat service codes PG, NG, FG, CG, MG, RG, SG, and HC as possible methane indicators, but do not rely only on the code; use notes, legends, and equipment context where visible.
6. Cross-check candidates against nearby notes, legends, equipment references, and line labels when visible.
7. Only return rows supported by visible evidence. If a field is unclear, leave it blank or mark it uncertain, and explain the uncertainty as a reviewer action.
8. Do not invent tag numbers, pipe sizes, stream codes, valve positions, accessibility, insulation, or methane relevance.
9. Estimate confidence for each row based on tag readability, symbol recognition, size/spec clarity, stream context, drawing-region visibility, and cross-reference quality.
10. Write evidenceText as a short QA sentence: what is visible, where it is visible, and why it supports this row.
11. Write uncertaintyReason as what the reviewer should verify next, not as a generic statement.

Bounding box requirements for QA/QC:
- For each row, return boundingBox as normalized page percentages from 0 to 100: x, y, width, height.
- The box must tightly surround the strongest visible evidence for the row, usually the exact tag text, line label, valve/instrument symbol, equipment label, or source symbol.
- x/y are the top-left corner of the box. width/height are the box size. Coordinates are relative to the full rendered page image, not PDF units.
- Prefer small evidence-level boxes over large drawing quadrants. Do not box an entire system area unless that is the only visible support.
- Bounding boxes are expected to be approximate but should be tight enough that a reviewer can identify the exact tag/symbol/line label quickly.
- Do not leave boundingBox null merely because the symbol is small, dense, or partially legible. If you can cite evidenceText for a returned row, you should normally provide the approximate page region for that evidence.
- Use slightly larger boxes only around dense symbol clusters where the exact source symbol is hard to isolate.
- When using a tile image, convert the tile-local evidence position back into full-page normalized coordinates using the tile bounds listed above.
- Return boundingBox as null only when the row is based on page-level metadata, inferred context, or evidence that cannot be located on the visible drawing image.

Return only JSON that conforms to the provided schema.
`;
}

function buildAuditPrompt({ documentName, pageNumber, extractionMode, accuracyMode, images, qaLearningSummary, firstPassResult }) {
  const basePrompt = buildExtractionPrompt({ documentName, pageNumber, extractionMode, accuracyMode, images, qaLearningSummary });
  return `${basePrompt}

SECOND-PASS AUDIT MODE:
You are auditing the previous extraction using the same drawing images and the same mandatory reference files.

Previous extraction JSON:
${JSON.stringify(firstPassResult, null, 2).slice(0, 60000)}

Audit task:
- Find visible rows the first pass missed.
- Correct material classification mistakes only when visible evidence and the reference files support the correction.
- Identify rows where methane relevance, source type, source subtype, DN, stream code, or boundingBox was materially wrong or left blank despite visible evidence.
- Do not repeat rows already found unless you are returning a materially better/corrected version.
- Return only missed/corrected rows supported by the image.
- Focus on dense areas, small instrument bubbles, line labels, valves, headers, drains/vents, tie-ins, equipment labels, and methane-bearing services.

Return JSON in the same schema. The rows array should contain only audit additions/corrections, not a repeat of the full first-pass result.`;
}

function round(value) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "0.00";
}

function isEnvFalse(value) {
  return ["0", "false", "off", "no", "disabled"].includes(String(value || "").trim().toLowerCase());
}

function isEnvTrue(value) {
  return ["1", "true", "on", "yes", "enabled"].includes(String(value || "").trim().toLowerCase());
}

function normalizeExtraction(result, pageNumber) {
  return {
    ...result,
    rows: (result.rows || []).map((row, index) => ({
      ...row,
      id: `ai-${Date.now()}-${index + 1}`,
      validationStatus: "pending",
      reviewerNotes: "",
      sourcePage: Number(row.sourcePage || pageNumber || 1),
      boundingBox: sanitizeBoundingBox(row.boundingBox)
    }))
  };
}

function mergeExtractionResults(firstPass, auditPass, pageNumber) {
  const mergedRows = [...(firstPass.rows || [])];
  const addedRows = [];
  const replacedRows = [];

  for (const auditRow of auditPass.rows || []) {
    const duplicateIndex = mergedRows.findIndex((row) => areDuplicateRows(row, auditRow));
    if (duplicateIndex === -1) {
      mergedRows.push(auditRow);
      addedRows.push(auditRow);
      continue;
    }
    if (isAuditRowMateriallyBetter(mergedRows[duplicateIndex], auditRow)) {
      mergedRows[duplicateIndex] = auditRow;
      replacedRows.push(auditRow);
    }
  }

  const warnings = [
    ...(firstPass.warnings || []),
    ...(auditPass.warnings || []).map((warning) => `Second-pass audit: ${warning}`)
  ];
  if (addedRows.length > 0) {
    warnings.push(`Second-pass audit added ${addedRows.length} missed/corrective row${addedRows.length === 1 ? "" : "s"}.`);
  }
  if (replacedRows.length > 0) {
    warnings.push(`Second-pass audit replaced ${replacedRows.length} duplicate row${replacedRows.length === 1 ? "" : "s"} with stronger evidence.`);
  }
  if (addedRows.length === 0 && replacedRows.length === 0) {
    warnings.push("Second-pass audit completed without adding non-duplicate rows.");
  }

  return {
    ...firstPass,
    documentSummary: {
      ...(firstPass.documentSummary || {}),
      pageNumber: Number(firstPass.documentSummary?.pageNumber || pageNumber || 1),
      notes: [
        firstPass.documentSummary?.notes || "",
        auditPass.documentSummary?.notes ? `Audit notes: ${auditPass.documentSummary.notes}` : ""
      ].filter(Boolean).join(" ")
    },
    warnings,
    rows: mergedRows
  };
}

function areDuplicateRows(rowA, rowB) {
  const keyA = rowDuplicateKey(rowA);
  const keyB = rowDuplicateKey(rowB);
  if (keyA && keyA === keyB) return true;

  const evidenceA = normalizeText(rowA.evidenceText);
  const evidenceB = normalizeText(rowB.evidenceText);
  if (evidenceA && evidenceA === evidenceB) return true;

  const tagA = normalizeText(rowA.tag);
  const tagB = normalizeText(rowB.tag);
  if (tagA && tagA === tagB && boxesOverlap(rowA.boundingBox, rowB.boundingBox, 0.28)) return true;

  const typeA = normalizeText(`${rowA.sourceType} ${rowA.sourceSubtype}`);
  const typeB = normalizeText(`${rowB.sourceType} ${rowB.sourceSubtype}`);
  return Boolean(typeA && typeA === typeB && boxesOverlap(rowA.boundingBox, rowB.boundingBox, 0.45));
}

function rowDuplicateKey(row) {
  const tag = normalizeText(row.tag);
  const sourceType = normalizeText(row.sourceType);
  const sourceSubtype = normalizeText(row.sourceSubtype);
  const stream = normalizeText(row.streamCode);
  if (!tag && !sourceType && !sourceSubtype) return "";
  return [tag, sourceType, sourceSubtype, stream].join("|");
}

function isAuditRowMateriallyBetter(currentRow, auditRow) {
  const currentScore = Number(currentRow.confidenceScore || 0);
  const auditScore = Number(auditRow.confidenceScore || 0);
  const currentEvidenceLength = String(currentRow.evidenceText || "").length;
  const auditEvidenceLength = String(auditRow.evidenceText || "").length;
  const currentHasBox = Boolean(currentRow.boundingBox);
  const auditHasBox = Boolean(auditRow.boundingBox);
  if (!currentHasBox && auditHasBox) return true;
  if (auditScore >= currentScore + 12) return true;
  return auditScore >= currentScore && auditEvidenceLength > currentEvidenceLength + 40;
}

function boxesOverlap(boxA, boxB, threshold) {
  if (!boxA || !boxB) return false;
  const ax1 = Number(boxA.x);
  const ay1 = Number(boxA.y);
  const ax2 = ax1 + Number(boxA.width);
  const ay2 = ay1 + Number(boxA.height);
  const bx1 = Number(boxB.x);
  const by1 = Number(boxB.y);
  const bx2 = bx1 + Number(boxB.width);
  const by2 = by1 + Number(boxB.height);
  if (![ax1, ay1, ax2, ay2, bx1, by1, bx2, by2].every(Number.isFinite)) return false;
  const overlapWidth = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const overlapHeight = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const overlapArea = overlapWidth * overlapHeight;
  if (overlapArea <= 0) return false;
  const areaA = Math.max(0.01, Number(boxA.width) * Number(boxA.height));
  const areaB = Math.max(0.01, Number(boxB.width) * Number(boxB.height));
  return overlapArea / Math.min(areaA, areaB) >= threshold;
}

function normalizeText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function sanitizeBoundingBox(box) {
  if (!box || typeof box !== "object") return null;
  const x = Number(box.x);
  const y = Number(box.y);
  const width = Number(box.width);
  const height = Number(box.height);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return null;
  }
  const safeX = clamp(x, 0, 100);
  const safeY = clamp(y, 0, 100);
  return {
    x: safeX,
    y: safeY,
    width: clamp(width, 0.5, 100 - safeX),
    height: clamp(height, 0.5, 100 - safeY)
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function readDocumentDirectory(fullPath, relativePath) {
  fs.mkdirSync(fullPath, { recursive: true });
  const entries = fs.readdirSync(fullPath, { withFileTypes: true })
    .map((entry) => {
      const entryFullPath = path.join(fullPath, entry.name);
      const entryRelativePath = relativePath ? `${relativePath}/${entry.name}` : entry.name;
      const stat = fs.statSync(entryFullPath);
      if (entry.isDirectory()) {
        return {
          type: "folder",
          name: entry.name,
          path: entryRelativePath,
          modifiedAt: stat.mtimeMs,
          children: readDocumentDirectory(entryFullPath, entryRelativePath).children
        };
      }
      return {
        type: "file",
        id: upsertDocument(db, {
          name: entry.name,
          path: entryRelativePath,
          size: stat.size,
          mimeType: getMimeType(entry.name),
          status: "uploaded"
        }).id,
        name: entry.name,
        path: entryRelativePath,
        size: stat.size,
        mimeType: getMimeType(entry.name),
        modifiedAt: stat.mtimeMs
      };
    })
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
    });

  return {
    type: "folder",
    name: relativePath ? path.basename(relativePath) : path.basename(sampleDir),
    path: relativePath,
    children: entries
  };
}

function resolveDocumentPath(relativePath = "") {
  const normalized = String(relativePath || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .join("/");
  const fullPath = path.resolve(sampleDir, normalized);
  const relative = path.relative(sampleDir, fullPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Document path must stay inside the project data folder.");
  }
  return fullPath;
}

function toDocumentPath(fullPath) {
  return path.relative(sampleDir, fullPath).replace(/\\/g, "/");
}

function sanitizeFolderName(name) {
  return sanitizePathName(name).replace(/\.[.\s]*$/g, "").trim();
}

function sanitizeFileName(name) {
  return sanitizePathName(path.basename(String(name || "upload")));
}

function sanitizePathName(name) {
  return String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function nextAvailableFilePath(targetFullPath, fileName) {
  const parsed = path.parse(fileName || "upload");
  const baseName = parsed.name || "upload";
  const extension = parsed.ext || "";
  let candidate = path.join(targetFullPath, `${baseName}${extension}`);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(targetFullPath, `${baseName} (${index})${extension}`);
    index += 1;
  }
  return candidate;
}

function nextAvailableEntryPath(targetFullPath, entryName) {
  const parsed = path.parse(entryName || "item");
  const baseName = parsed.name || "item";
  const extension = parsed.ext || "";
  let candidate = path.join(targetFullPath, `${baseName}${extension}`);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(targetFullPath, `${baseName} (${index})${extension}`);
    index += 1;
  }
  return candidate;
}

function isSameOrChildPath(candidatePath, parentPath) {
  const relative = path.relative(parentPath, candidatePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function getMimeType(fileName) {
  const extension = path.extname(String(fileName || "")).toLowerCase();
  const types = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".json": "application/json",
    ".md": "text/markdown",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  };
  return types[extension] || "application/octet-stream";
}

// buildDemoExtraction() was DELETED here (2026-07-12).
//
// It fabricated two plausible-looking register rows — including a real-looking Client tag
// (`420.0.RB.004`) and convincing evidence text — and /api/extract served them on HTTP 200
// whenever OPENAI_API_KEY was missing. Once in the register they were indistinguishable from
// genuine extractions and could be reviewed, approved and exported as real engineering data.
//
// It is not left behind as dead code on purpose: a fabricated-row generator sitting in the
// file is an invitation to wire it back in "just for local dev". /api/extract now returns
// 503 OPENAI_KEY_MISSING instead.

app.listen(port, "127.0.0.1", () => {
  console.log(`ExtractIQ API listening on http://127.0.0.1:${port}`);
  // No "Demo fallback" mode any more — without a key, extraction fails loudly rather than
  // quietly serving invented rows.
  console.log(`Mode: ${process.env.OPENAI_API_KEY ? "OpenAI live" : "NOT CONFIGURED — extraction will fail (set OPENAI_API_KEY)"}`);
});
