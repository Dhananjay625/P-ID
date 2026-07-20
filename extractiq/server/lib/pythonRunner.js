import { spawn } from "node:child_process";
import path from "node:path";

export function runJsonPython(scriptPath, args, { timeoutMs = 120000, python: pythonOverride } = {}) {
  const configuredPython = pythonOverride || process.env.PYTHON || process.env.PYTHON_EXE || "";
  const python = configuredPython
    ? path.isAbsolute(configuredPython)
      ? configuredPython
      : path.resolve(process.cwd(), configuredPython)
    : "python";
  return new Promise((resolve, reject) => {
    const child = spawn(python, [scriptPath, ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Python script timed out after ${timeoutMs}ms: ${scriptPath}`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = stdout.trim();
      let payload;
      try {
        payload = text ? JSON.parse(text) : {};
      } catch (error) {
        reject(new Error(`Python script returned non-JSON output (${scriptPath}): ${text.slice(0, 200)} ${stderr}`));
        return;
      }
      if (code !== 0 || payload.ok === false) {
        const detail = payload.error?.detail ? ` ${payload.error.detail}` : "";
        const message = payload.error?.message || `Python script failed with exit code ${code}.`;
        const wrapped = new Error(`${message}${detail}`);
        wrapped.code = payload.error?.code || "PYTHON_SCRIPT_FAILED";
        wrapped.payload = payload;
        reject(wrapped);
        return;
      }
      resolve(payload);
    });
  });
}
