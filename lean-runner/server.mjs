import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT ?? 10000);
const SECRET = process.env.LEAN_RUNNER_SECRET ?? "";
const MAX_CODE_CHARS = 15_000;
const LEAN_TIMEOUT_MS = 12_000;

// Serialize Lean executions so 512 MB RAM on Render Free is never overwhelmed
let queue = Promise.resolve();
function runSerialized(fn) {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = req.url ?? "/";

  if (req.method === "GET" && (url === "/" || url === "/health")) {
    sendJson(res, 200, {
      status: "ok",
      engine: "lean4",
      planProfile: "render-free-512mb",
    });
    return;
  }

  if (req.method !== "POST" || url !== "/verify") {
    sendJson(res, 404, { error: "Not found" });
    return;
  }

  if (SECRET && req.headers.authorization !== `Bearer ${SECRET}`) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }

  let rawBody = "";
  for await (const chunk of req) {
    rawBody += chunk;
    if (rawBody.length > 64_000) {
      sendJson(res, 413, { verified: false, stderr: "Payload too large" });
      return;
    }
  }

  let leanCode = "";
  try {
    const parsed = JSON.parse(rawBody);
    leanCode = typeof parsed.leanCode === "string" ? parsed.leanCode : "";
  } catch {
    sendJson(res, 400, { verified: false, stderr: "Invalid JSON payload" });
    return;
  }

  if (!leanCode.trim()) {
    sendJson(res, 400, { verified: false, stderr: "leanCode is required" });
    return;
  }

  if (leanCode.length > MAX_CODE_CHARS) {
    sendJson(res, 400, { verified: false, stderr: "leanCode exceeds size limit" });
    return;
  }

  const usedSorry = /\bsorry\b/.test(leanCode);
  if (usedSorry) {
    sendJson(res, 200, {
      verified: false,
      usedSorry: true,
      stdout: "",
      stderr: "Proof rejected because it contains 'sorry'.",
    });
    return;
  }

  const result = await runSerialized(async () => {
    const workDir = await mkdtemp(join(tmpdir(), "lean-check-"));
    const filePath = join(workDir, "ProofCheck.lean");

    try {
      await writeFile(filePath, leanCode, "utf8");
      const { stdout, stderr } = await execFileAsync("lean", [filePath], {
        timeout: LEAN_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        env: {
          PATH: process.env.PATH ?? "/opt/elan/bin:/usr/local/bin:/usr/bin:/bin",
          ELAN_HOME: "/opt/elan",
          HOME: workDir,
        },
      });

      return {
        verified: true,
        usedSorry: false,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      };
    } catch (err) {
      const e = err ?? {};
      return {
        verified: false,
        usedSorry: false,
        stdout: typeof e.stdout === "string" ? e.stdout.trim() : "",
        stderr:
          typeof e.stderr === "string" && e.stderr.trim()
            ? e.stderr.trim()
            : typeof e.message === "string"
              ? e.message.trim()
              : "Lean execution failed",
      };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  sendJson(res, 200, result);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Lean 4 Render runner listening on port ${PORT}`);
});