import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createTriageServer } from "../server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createTriageServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  baseUrl = "http://127.0.0.1:" + port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function postRaw(body) {
  const res = await fetch(baseUrl + "/api/triage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { status: res.status, json: await res.json() };
}

describe("POST /api/triage", () => {
  it("returns ready topic and draft for delivery, pricing, and other", async () => {
    const r1 = await postRaw(JSON.stringify({ text: "Когда приедет доставка заказа?" }));
    assert.equal(r1.status, 200);
    assert.equal(r1.json.status, "ready");
    assert.equal(r1.json.topic, "delivery");
    assert.ok(r1.json.draft.trim().length > 0);

    const r2 = await postRaw(JSON.stringify({ text: "Подскажите стоимость тарифа" }));
    assert.equal(r2.status, 200);
    assert.equal(r2.json.status, "ready");
    assert.equal(r2.json.topic, "pricing");

    const r3 = await postRaw(JSON.stringify({ text: "Нужна консультация по аккаунту" }));
    assert.equal(r3.status, 200);
    assert.equal(r3.json.status, "ready");
    assert.equal(r3.json.topic, "other");
  });

  it("returns 400 invalid_input for empty, whitespace, missing, non-string, or broken JSON", async () => {
    for (const payload of [
      "{bad json",
      JSON.stringify({}),
      JSON.stringify({ text: "" }),
      JSON.stringify({ text: "   \n\t  " }),
      JSON.stringify({ text: 42 }),
      JSON.stringify({ text: null }),
    ]) {
      const res = await postRaw(payload);
      assert.equal(res.status, 400);
      assert.deepEqual(res.json, { status: "invalid_input" });
    }
  });

  it("falls back to manual_review within ~300ms on [timeout]", async () => {
    const start = Date.now();
    const res = await postRaw(JSON.stringify({ text: "Запрос [timeout]" }));
    const elapsed = Date.now() - start;
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { status: "manual_review", topic: null, draft: null });
    assert.ok(elapsed < 800, "Expected timeout around 300ms, got " + elapsed + "ms");
  });

  for (const tag of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    it("falls back to manual_review on " + tag, async () => {
      const res = await postRaw(JSON.stringify({ text: "Заявка " + tag }));
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { status: "manual_review", topic: null, draft: null });
    });
  }
});
