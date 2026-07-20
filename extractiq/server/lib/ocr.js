import path from "node:path";
import { normalizeConfidenceScore } from "./confidence.js";
import { tileBoxToPageBox } from "./coordinates.js";
import { runJsonPython } from "./pythonRunner.js";

export async function runOCR({ appRoot, tile }) {
  const scriptPath = path.resolve(appRoot, "server", "scripts", "paddle_ocr.py");
  const payload = await runJsonPython(scriptPath, [
    "--image-path", tile.imagePath,
    "--document-id", tile.documentId,
    "--page-number", String(tile.pageNumber),
    "--source-tile-id", tile.id
  ], {
    timeoutMs: 60000,
    // OCR runs in its own PaddleOCR 3.x / PP-OCRv5 env, separate from the render/symbol
    // interpreter (PYTHON). Falls back to PYTHON when PYTHON_OCR is unset.
    python: process.env.PYTHON_OCR || undefined
  });

  return (payload.results || []).map((result) => ({
    ...result,
    bbox: tileBoxToPageBox(result.bbox, tile),
    confidence: normalizeConfidenceScore(result.confidence)
  }));
}
