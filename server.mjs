import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { classify } from "./mock-ai.mjs";

const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);
const AI_TIMEOUT_MS = 300;
const MAX_BODY_BYTES = 1_000_000;

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function manualReview() {
  return { status: "manual_review", topic: null, draft: null };
}

export function validateAiOutput(raw) {
  if (typeof raw !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { topic, draft } = parsed;
  if (typeof topic !== "string" || !ALLOWED_TOPICS.has(topic)) return null;
  if (typeof draft !== "string" || draft.trim().length === 0) return null;
  return { status: "ready", topic, draft };
}

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) return { ok: false };
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return { ok: true, data: parsed };
  } catch {
    return { ok: false };
  }
}

async function classifyWithTimeout(text, timeoutMs = AI_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("AI timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => classify(text, { signal: controller.signal })),
      timeoutPromise,
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function handleTriage(request, response) {
  const body = await readJsonBody(request);
  if (
    !body.ok ||
    !body.data ||
    typeof body.data !== "object" ||
    Array.isArray(body.data) ||
    typeof body.data.text !== "string" ||
    body.data.text.trim().length === 0
  ) {
    return json(response, 400, { status: "invalid_input" });
  }

  try {
    const raw = await classifyWithTimeout(body.data.text, AI_TIMEOUT_MS);
    const validated = validateAiOutput(raw);
    return json(response, 200, validated ?? manualReview());
  } catch {
    return json(response, 200, manualReview());
  }
}

export function createTriageServer() {
  return createServer(async (request, response) => {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    if (request.method === "GET" && pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || pathname !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || 3000);
  createTriageServer().listen(port, "127.0.0.1", () => {
    console.log("Listening on http://127.0.0.1:" + port);
  });
}
