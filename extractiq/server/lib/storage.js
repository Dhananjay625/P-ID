import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

let database;

export function getDb(appRoot) {
  if (database) return database;
  const dataDir = path.resolve(appRoot, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  database = new Database(path.join(dataDir, "extractiq.sqlite"));
  database.pragma("journal_mode = WAL");
  database.pragma("foreign_keys = ON");
  migrate(database);
  return database;
}

export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      mime_type TEXT,
      size INTEGER,
      status TEXT NOT NULL DEFAULT 'uploaded',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS document_pages (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      pdf_width REAL,
      pdf_height REAL,
      image_width INTEGER NOT NULL,
      image_height INTEGER NOT NULL,
      dpi INTEGER NOT NULL,
      render_scale_x REAL NOT NULL,
      render_scale_y REAL NOT NULL,
      rotation INTEGER NOT NULL DEFAULT 0,
      image_path TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(document_id, page_number),
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS document_tiles (
      id TEXT PRIMARY KEY,
      page_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      tile_x INTEGER NOT NULL,
      tile_y INTEGER NOT NULL,
      tile_width INTEGER NOT NULL,
      tile_height INTEGER NOT NULL,
      overlap INTEGER NOT NULL,
      image_path TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(page_id) REFERENCES document_pages(id) ON DELETE CASCADE,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ocr_results (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      source_tile_id TEXT,
      raw_text TEXT NOT NULL,
      cleaned_text TEXT NOT NULL,
      bbox_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS extraction_candidates (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      source_tile_id TEXT,
      text TEXT NOT NULL,
      cleaned_text TEXT NOT NULL,
      bbox_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      candidate_type TEXT NOT NULL,
      nearby_text TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    -- Raw visual symbol detections (YOLOv5 / classical CV), one row per detected symbol per page.
    -- Kept separate from extraction_candidates so the review UI can overlay exactly what the detector
    -- saw (box + class + confidence) independently of the downstream candidate/LLM logic.
    CREATE TABLE IF NOT EXISTS symbol_detections (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      symbol_type TEXT NOT NULL,
      symbol_group TEXT,
      bbox_json TEXT NOT NULL,
      confidence REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ai_extraction_results (
      id TEXT PRIMARY KEY,
      candidate_id TEXT,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      source_tile_id TEXT,
      category TEXT NOT NULL,
      tag TEXT,
      description TEXT,
      bbox_json TEXT NOT NULL,
      evidence_text TEXT,
      confidence REAL NOT NULL,
      reasoning_short TEXT,
      needs_review INTEGER NOT NULL DEFAULT 1,
      rejected_reason TEXT,
      raw_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS validated_extractions (
      id TEXT PRIMARY KEY,
      ai_result_id TEXT,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      source_tile_ids_json TEXT NOT NULL DEFAULT '[]',
      category TEXT NOT NULL,
      tag TEXT,
      description TEXT,
      bbox_json TEXT NOT NULL,
      evidence_text TEXT,
      confidence REAL NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'pending_review',
      rejected_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS review_actions (
      id TEXT PRIMARY KEY,
      extraction_id TEXT,
      document_id TEXT NOT NULL,
      action TEXT NOT NULL,
      patch_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS processing_logs (
      id TEXT PRIMARY KEY,
      document_id TEXT,
      stage TEXT NOT NULL,
      level TEXT NOT NULL,
      message TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Seed label store for the multi-run review layer (stages/reviewCompiler.js).
    --
    -- This is the reason multi-run review is worth its N-times API cost. We have no ground
    -- truth, which blocks recall measurement, threshold calibration, and — above all —
    -- training any local model to replace the paid validator. How often a candidate
    -- survives independent validation runs is the cheapest available PROXY for the labels
    -- we lack: unanimous candidates are near-free pseudo-labels, and the disagreement band
    -- is precisely where scarce human labelling effort should be aimed.
    --
    -- Append-only, one row per candidate per sweep, keyed by candidate_id (stable across
    -- runs because every stage before the LLM call is deterministic). Never overwritten:
    -- re-running review on a document adds a new sweep, so the label history stays
    -- auditable and a later model change shows up as a shift rather than silently
    -- erasing what came before.
    CREATE TABLE IF NOT EXISTS candidate_agreement_labels (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      candidate_id TEXT NOT NULL,
      tag TEXT,
      category TEXT,
      runs_validated INTEGER NOT NULL,
      runs_total INTEGER NOT NULL,
      agreement REAL,
      agreement_level TEXT NOT NULL,
      model TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agreement_labels_document ON candidate_agreement_labels(document_id);
    CREATE INDEX IF NOT EXISTS idx_agreement_labels_candidate ON candidate_agreement_labels(candidate_id);
  `);

  // Additive columns on the register, for rows produced by a multi-run review sweep.
  // NULL on every row from a normal single-run extraction, which is the honest value:
  // "this row has no agreement signal", not "this row agreed 0 times".
  for (const [column, type] of [
    ["candidate_id", "TEXT"],
    ["runs_validated", "INTEGER"],
    ["runs_total", "INTEGER"],
    ["agreement", "REAL"],
    ["agreement_level", "TEXT"],
    // The model's ADVISORY doubt, kept separate from the authoritative `rejected_reason` so it can
    // never delete a row (2026-07-14 hard-delete bug). `model_contradiction` marks the incoherent
    // case: confident + valid tag + self-rejected.
    ["model_rejection_note", "TEXT"],
    ["model_contradiction", "INTEGER"]
  ]) {
    // SQLite's ALTER TABLE ADD COLUMN has no IF NOT EXISTS. Re-running migrate() on an
    // already-migrated database throws duplicate-column, which is the expected no-op.
    try {
      db.exec(`ALTER TABLE validated_extractions ADD COLUMN ${column} ${type}`);
    } catch (error) {
      if (!/duplicate column name/i.test(error.message)) throw error;
    }
  }
}

/**
 * Append one pseudo-label: how often this candidate survived independent validation.
 * Called once per compiled candidate per review sweep. See candidate_agreement_labels.
 */
export function insertCandidateAgreementLabel(db, label) {
  db.prepare(`
    INSERT INTO candidate_agreement_labels (
      id, document_id, page_number, candidate_id, tag, category,
      runs_validated, runs_total, agreement, agreement_level, model
    )
    VALUES (@id, @documentId, @pageNumber, @candidateId, @tag, @category,
      @runsValidated, @runsTotal, @agreement, @agreementLevel, @model)
  `).run({
    id: makeId("lbl"),
    documentId: label.documentId,
    pageNumber: label.pageNumber,
    candidateId: label.candidateId,
    tag: label.tag ?? null,
    category: label.category ?? null,
    runsValidated: label.runsValidated,
    runsTotal: label.runsTotal,
    agreement: label.agreement ?? null,
    agreementLevel: label.agreementLevel,
    model: label.model ?? null
  });
}

export function upsertDocument(db, { id = makeId("doc"), name, path: documentPath, mimeType = "", size = 0, status = "uploaded" }) {
  const existing = db.prepare("SELECT * FROM documents WHERE path = ?").get(documentPath);
  const documentId = existing?.id || id;
  db.prepare(`
    INSERT INTO documents (id, name, path, mime_type, size, status, updated_at)
    VALUES (@id, @name, @path, @mimeType, @size, @status, CURRENT_TIMESTAMP)
    ON CONFLICT(path) DO UPDATE SET
      name = excluded.name,
      mime_type = excluded.mime_type,
      size = excluded.size,
      status = excluded.status,
      updated_at = CURRENT_TIMESTAMP
  `).run({ id: documentId, name, path: documentPath, mimeType, size, status });
  return getDocument(db, documentId);
}

export function getDocument(db, id) {
  return db.prepare("SELECT id, name, path, mime_type AS mimeType, size, status FROM documents WHERE id = ?").get(id);
}

export function getDocumentByPath(db, documentPath) {
  return db.prepare("SELECT id, name, path, mime_type AS mimeType, size, status FROM documents WHERE path = ?").get(documentPath);
}

export function replaceDocumentProcessingData(db, documentId) {
  db.prepare("DELETE FROM validated_extractions WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM ai_extraction_results WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM extraction_candidates WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM symbol_detections WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM ocr_results WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM document_tiles WHERE document_id = ?").run(documentId);
  db.prepare("DELETE FROM document_pages WHERE document_id = ?").run(documentId);
}

export function insertPage(db, page) {
  db.prepare(`
    INSERT INTO document_pages (
      id, document_id, page_number, pdf_width, pdf_height, image_width, image_height,
      dpi, render_scale_x, render_scale_y, rotation, image_path
    )
    VALUES (@id, @documentId, @pageNumber, @pdfWidth, @pdfHeight, @imageWidth, @imageHeight,
      @dpi, @renderScaleX, @renderScaleY, @rotation, @imagePath)
  `).run(page);
}

export function insertTile(db, tile) {
  db.prepare(`
    INSERT INTO document_tiles (
      id, page_id, document_id, page_number, tile_x, tile_y, tile_width, tile_height, overlap, image_path
    )
    VALUES (@id, @pageId, @documentId, @pageNumber, @tileX, @tileY, @tileWidth, @tileHeight, @overlap, @imagePath)
  `).run(tile);
}

export function insertOcrResult(db, result) {
  db.prepare(`
    INSERT INTO ocr_results (
      id, document_id, page_number, source_tile_id, raw_text, cleaned_text, bbox_json, confidence, provider
    )
    VALUES (@id, @documentId, @pageNumber, @sourceTileId, @rawText, @cleanedText, @bboxJson, @confidence, @provider)
  `).run({ ...result, bboxJson: JSON.stringify(result.bbox) });
}

export function replaceDocumentSymbols(db, documentId) {
  db.prepare("DELETE FROM symbol_detections WHERE document_id = ?").run(documentId);
}

export function insertSymbolDetection(db, symbol) {
  db.prepare(`
    INSERT INTO symbol_detections (id, document_id, page_number, symbol_type, symbol_group, bbox_json, confidence)
    VALUES (@id, @documentId, @pageNumber, @symbolType, @symbolGroup, @bboxJson, @confidence)
  `).run({
    id: symbol.id,
    documentId: symbol.documentId,
    pageNumber: symbol.pageNumber,
    symbolType: symbol.type || "symbol",
    symbolGroup: symbol.group || null,
    bboxJson: JSON.stringify(symbol.bbox),
    confidence: symbol.confidence ?? 0
  });
}

export function insertCandidate(db, candidate) {
  db.prepare(`
    INSERT INTO extraction_candidates (
      id, document_id, page_number, source_tile_id, text, cleaned_text, bbox_json, confidence, candidate_type, nearby_text
    )
    VALUES (@id, @documentId, @pageNumber, @sourceTileId, @text, @cleanedText, @bboxJson, @confidence, @candidateType, @nearbyText)
  `).run({ ...candidate, bboxJson: JSON.stringify(candidate.bbox) });
}

export function insertAiResult(db, result) {
  db.prepare(`
    INSERT INTO ai_extraction_results (
      id, candidate_id, document_id, page_number, source_tile_id, category, tag, description,
      bbox_json, evidence_text, confidence, reasoning_short, needs_review, rejected_reason, raw_json
    )
    VALUES (@id, @candidateId, @documentId, @pageNumber, @sourceTileId, @category, @tag, @description,
      @bboxJson, @evidenceText, @confidence, @reasoningShort, @needsReview, @rejectedReason, @rawJson)
  `).run({
    ...result,
    bboxJson: JSON.stringify(result.bbox),
    needsReview: result.needsReview ? 1 : 0,
    rawJson: JSON.stringify(result.raw || result)
  });
}

export function insertValidatedExtraction(db, item) {
  db.prepare(`
    INSERT INTO validated_extractions (
      id, ai_result_id, document_id, page_number, source_tile_ids_json, category, tag, description,
      bbox_json, evidence_text, confidence, review_status, rejected_reason,
      candidate_id, runs_validated, runs_total, agreement, agreement_level,
      model_rejection_note, model_contradiction
    )
    VALUES (@id, @aiResultId, @documentId, @pageNumber, @sourceTileIdsJson, @category, @tag, @description,
      @bboxJson, @evidenceText, @confidence, @reviewStatus, @rejectedReason,
      @candidateId, @runsValidated, @runsTotal, @agreement, @agreementLevel,
      @modelRejectionNote, @modelContradiction)
  `).run({
    ...item,
    modelRejectionNote: item.modelRejectionNote || "",
    modelContradiction: item.modelContradiction ? 1 : 0,
    sourceTileIdsJson: JSON.stringify(item.sourceTileIds || []),
    bboxJson: JSON.stringify(item.bbox),
    // Agreement fields exist only on rows compiled from a multi-run review sweep. On a
    // normal single-run extraction they are absent, and NULL is the truthful value —
    // "no agreement signal was measured", which the UI must not render as 0/1 agreement.
    candidateId: item.candidateId ?? null,
    runsValidated: item.runsValidated ?? null,
    runsTotal: item.runsTotal ?? null,
    agreement: item.agreement ?? null,
    agreementLevel: item.agreementLevel ?? null
  });
}

// All stored validated rows for a document (every page), newest-processing-order. Used to repopulate
// the review register when a previously-processed document is re-opened, so stored extractions show
// without re-running the pipeline. Returns rows shaped for mapReviewItemToLegacyRow.
export function getValidatedExtractions(db, documentId) {
  return db.prepare(`
    SELECT id, page_number AS pageNumber, category, tag, description, bbox_json AS bboxJson,
      confidence, evidence_text AS evidenceText, review_status AS reviewStatus,
      rejected_reason AS rejectedReason, model_rejection_note AS modelRejectionNote,
      model_contradiction AS modelContradiction
    FROM validated_extractions WHERE document_id = ? ORDER BY page_number, created_at
  `).all(documentId).map((row) => ({
    ...parseBboxRow(row),
    modelContradiction: Boolean(row.modelContradiction)
  }));
}

export function getPage(db, documentId, pageNumber) {
  return db.prepare(`
    SELECT id, document_id AS documentId, page_number AS pageNumber, pdf_width AS pdfWidth, pdf_height AS pdfHeight,
      image_width AS imageWidth, image_height AS imageHeight, dpi, render_scale_x AS renderScaleX,
      render_scale_y AS renderScaleY, rotation, image_path AS imagePath
    FROM document_pages
    WHERE document_id = ? AND page_number = ?
  `).get(documentId, pageNumber);
}

export function getPages(db, documentId) {
  return db.prepare(`
    SELECT id, document_id AS documentId, page_number AS pageNumber, pdf_width AS pdfWidth, pdf_height AS pdfHeight,
      image_width AS imageWidth, image_height AS imageHeight, dpi, render_scale_x AS renderScaleX,
      render_scale_y AS renderScaleY, rotation, image_path AS imagePath
    FROM document_pages
    WHERE document_id = ?
    ORDER BY page_number
  `).all(documentId);
}

export function getOverlays(db, documentId, pageNumber) {
  return {
    page: getPage(db, documentId, pageNumber),
    tiles: db.prepare(`
      SELECT id, tile_x AS tileX, tile_y AS tileY, tile_width AS tileWidth, tile_height AS tileHeight, overlap, image_path AS imagePath
      FROM document_tiles WHERE document_id = ? AND page_number = ? ORDER BY tile_y, tile_x
    `).all(documentId, pageNumber),
    ocr: db.prepare(`
      SELECT id, raw_text AS rawText, cleaned_text AS cleanedText, bbox_json AS bboxJson, confidence, provider, source_tile_id AS sourceTileId
      FROM ocr_results WHERE document_id = ? AND page_number = ?
    `).all(documentId, pageNumber).map(parseBboxRow),
    candidates: db.prepare(`
      SELECT id, text, cleaned_text AS cleanedText, bbox_json AS bboxJson, confidence, candidate_type AS candidateType, nearby_text AS nearbyText, source_tile_id AS sourceTileId
      FROM extraction_candidates WHERE document_id = ? AND page_number = ?
    `).all(documentId, pageNumber).map(parseBboxRow),
    symbols: db.prepare(`
      SELECT id, symbol_type AS symbolType, symbol_group AS symbolGroup, bbox_json AS bboxJson, confidence
      FROM symbol_detections WHERE document_id = ? AND page_number = ?
    `).all(documentId, pageNumber).map(parseBboxRow),
    rawAi: db.prepare(`
      SELECT id, category, tag, bbox_json AS bboxJson, confidence, evidence_text AS evidenceText, rejected_reason AS rejectedReason, source_tile_id AS sourceTileId
      FROM ai_extraction_results WHERE document_id = ? AND page_number = ?
    `).all(documentId, pageNumber).map(parseBboxRow),
    validated: db.prepare(`
      SELECT id, category, tag, description, bbox_json AS bboxJson, confidence, evidence_text AS evidenceText,
        review_status AS reviewStatus, rejected_reason AS rejectedReason, source_tile_ids_json AS sourceTileIdsJson
      FROM validated_extractions WHERE document_id = ? AND page_number = ?
    `).all(documentId, pageNumber).map((row) => ({
      ...parseBboxRow(row),
      sourceTileIds: safeJson(row.sourceTileIdsJson, [])
    }))
  };
}

export function updateReviewStatus(db, extractionId, documentId, patch) {
  const current = db.prepare("SELECT * FROM validated_extractions WHERE id = ?").get(extractionId);
  if (!current) return null;
  const next = {
    reviewStatus: patch.reviewStatus || current.review_status,
    category: patch.category ?? current.category,
    tag: patch.tag ?? current.tag,
    bboxJson: patch.bbox ? JSON.stringify(patch.bbox) : current.bbox_json,
    rejectedReason: patch.rejectedReason ?? current.rejected_reason
  };
  db.prepare(`
    UPDATE validated_extractions
    SET review_status = @reviewStatus, category = @category, tag = @tag, bbox_json = @bboxJson,
      rejected_reason = @rejectedReason, updated_at = CURRENT_TIMESTAMP
    WHERE id = @id
  `).run({ ...next, id: extractionId });
  insertReviewAction(db, {
    id: makeId("review"),
    extractionId,
    documentId,
    action: patch.reviewStatus || "corrected",
    patch
  });
  return db.prepare("SELECT * FROM validated_extractions WHERE id = ?").get(extractionId);
}

export function insertReviewAction(db, action) {
  db.prepare(`
    INSERT INTO review_actions (id, extraction_id, document_id, action, patch_json)
    VALUES (@id, @extractionId, @documentId, @action, @patchJson)
  `).run({ ...action, patchJson: JSON.stringify(action.patch || {}) });
}

export function insertProcessingLog(db, { id = makeId("log"), documentId = null, stage, level = "info", message, details = {} }) {
  db.prepare(`
    INSERT INTO processing_logs (id, document_id, stage, level, message, details_json)
    VALUES (@id, @documentId, @stage, @level, @message, @detailsJson)
  `).run({ id, documentId, stage, level, message, detailsJson: JSON.stringify(details || {}) });
}

export function makeId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseBboxRow(row) {
  const { bboxJson, ...rest } = row;
  return { ...rest, bbox: safeJson(bboxJson, null) };
}

function safeJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}
