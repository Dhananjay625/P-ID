import path from "node:path";
import { runJsonPython } from "./pythonRunner.js";

// Which detector script backs symbol detection. Default is the pretrained YOLOv5 model
// (detect_symbols_yolo.py) — validated in task #13 at 15-16/16 valve recall vs the classical
// detector's 0/16. Set SYMBOL_DETECTOR=classical to fall back to the OpenCV shape detector.
const DETECTOR_SCRIPT = process.env.SYMBOL_DETECTOR === "classical"
  ? "detect_symbols.py"
  : "detect_symbols_yolo.py";

// YOLO runs a dozen+ native-resolution tiles through the model on CPU, which is far slower than the
// classical single-pass detector — so the timeout is generous. Override with SYMBOL_DETECT_TIMEOUT_MS.
const DETECT_TIMEOUT_MS = Number(process.env.SYMBOL_DETECT_TIMEOUT_MS) || 300000;

export async function detectPageSymbols({ appRoot, page }) {
  if (!page?.imagePath) return [];
  const scriptPath = path.resolve(appRoot, "server", "scripts", DETECTOR_SCRIPT);
  const payload = await runJsonPython(scriptPath, [
    "--image-path", page.imagePath,
    "--document-id", page.documentId,
    "--page-number", String(page.pageNumber)
  ], { timeoutMs: DETECT_TIMEOUT_MS });
  return Array.isArray(payload.symbols) ? payload.symbols : [];
}
