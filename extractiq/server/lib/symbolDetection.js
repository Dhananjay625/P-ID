import path from "node:path";
import { runJsonPython } from "./pythonRunner.js";

export async function detectPageSymbols({ appRoot, page }) {
  if (!page?.imagePath) return [];
  const scriptPath = path.resolve(appRoot, "server", "scripts", "detect_symbols.py");
  const payload = await runJsonPython(scriptPath, [
    "--image-path", page.imagePath,
    "--document-id", page.documentId,
    "--page-number", String(page.pageNumber)
  ], { timeoutMs: 90000 });
  return Array.isArray(payload.symbols) ? payload.symbols : [];
}
