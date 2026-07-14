import fs from "node:fs";
import path from "node:path";
import { runJsonPython } from "./pythonRunner.js";

export async function renderDocumentToImages({ appRoot, document, sourcePath, dpi = 240 }) {
  const outputDir = path.resolve(appRoot, "data", "renders", document.id);
  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.mkdirSync(outputDir, { recursive: true });
  const scriptPath = path.resolve(appRoot, "server", "scripts", "render_document.py");
  const payload = await runJsonPython(scriptPath, [
    "--input", sourcePath,
    "--document-id", document.id,
    "--output-dir", outputDir,
    "--dpi", String(dpi)
  ], { timeoutMs: 180000 });
  return payload.pages || [];
}

export async function measureBlankCrop({ appRoot, pageImagePath, bbox }) {
  const scriptPath = path.resolve(appRoot, "server", "scripts", "crop_metrics.py");
  const payload = await runJsonPython(scriptPath, [
    "--image-path", pageImagePath,
    "--box-json", JSON.stringify(bbox)
  ], { timeoutMs: 30000 });
  return payload.metrics;
}
