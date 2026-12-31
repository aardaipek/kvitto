import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../../src/app/server.js";
import { Store } from "../../src/app/store.js";
import { CONTRACT } from "../../src/version.js";
import { simple } from "./fixtures.js";

const KEY = "k".repeat(43);

async function app() {
  const dir = mkdtempSync(join(tmpdir(), "kvitto-app-"));
  const store = await Store.open(join(dir, "receipts.db"));
  const server = createApp({
    store,
    keyHash: createHash("sha256").update(KEY).digest("hex"),
    publicPort: 4000,
    workDir: join(dir, "tmp"),
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; body: any; headers: Record<string, unknown> }>((ok, fail) => {
      const sent = request(
        { host: "127.0.0.1", port, method, path, headers: { host: "127.0.0.1:4000", authorization: `Bearer ${KEY}`, ...headers } },
        (response) => {
          let text = "";
          response.on("data", (d) => (text += d));
          response.on("end", () => ok({ status: response.statusCode!, body: JSON.parse(text), headers: response.headers }));
        },
      );
      sent.on("error", fail);
      sent.end(body);
    });
  const json = { "content-type": "application/json" };
  const close = () => {
    server.closeAllConnections();
    server.close();
    store.close();
  };
  return { call, json, close, store };
}

test("a wrong Host, any Origin and a missing or wrong key are refused; no CORS permission is given", async () => {
  const { call, json, close, store } = await app();
  try {
    assert.equal((await call("GET", "/v1/status")).status, 200);
    assert.equal((await call("GET", "/v1/status", { host: "localhost:4000" })).status, 200);
    for (const host of ["example.test:4000", "127.0.0.1:4001", "127.0.0.1", ""])
      assert.equal((await call("GET", "/v1/status", { host })).status, 403, host);
    for (const origin of ["https://example.test", "http://127.0.0.1:4000", "null"])
      assert.equal((await call("GET", "/v1/status", { origin })).status, 403, origin);
    for (const authorization of ["", "Bearer wrong", KEY])
      assert.equal((await call("GET", "/v1/status", { authorization })).status, 401);
    const sent = JSON.stringify({ contract: CONTRACT, receipt: simple() });
    assert.equal((await call("POST", "/v1/receipts", { ...json, authorization: "Bearer no" }, sent)).status, 401);
    assert.equal((await call("POST", "/v1/receipts", { "content-type": "text/plain" }, sent)).status, 415);
    assert.equal(store.count(), 0);
    const preflight = await call("OPTIONS", "/v1/status", { origin: "https://example.test", authorization: "" });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers["access-control-allow-origin"], undefined);
  } finally {
    close();
  }
});

test("another contract version and a malformed receipt are refused", async () => {
  const { call, json, close, store } = await app();
  try {
    const post = (value: unknown) => call("POST", "/v1/receipts", json, JSON.stringify(value));
    const old = await post({ contract: CONTRACT + 1, receipt: simple() });
    assert.equal(old.status, 409);
    for (const receipt of [null, {}, { ...simple(), sessionId: "../x" }, { ...simple(), calls: [{}] }])
      assert.equal((await post({ contract: CONTRACT, receipt })).status, 400);
    assert.equal(store.count(), 0);
    assert.deepEqual((await post({ contract: CONTRACT, receipt: simple() })).body, { outcome: "stored" });
    const list = await call("GET", "/v1/list");
    assert.equal(list.body.rows[0].durationMs, 60_000);
    assert.ok(Math.abs(list.body.rows[0].undetailedUsd - 1) < 1e-9);
  } finally {
    close();
  }
});

test("settings: idle hours outside 1 to 720 are rejected and nothing is stored", async () => {
  const { call, json, close } = await app();
  try {
    const put = (value: unknown) => call("PUT", "/v1/settings", json, JSON.stringify(value));
    for (const idleHours of [0, 721, 1.5, "", null]) {
      const answer = await put({ hideOnShare: false, idleHours });
      assert.equal(answer.status, 400, String(idleHours));
      assert.match(answer.body.error, /whole number from 1 to 720/);
    }
    assert.equal((await call("GET", "/v1/settings")).body.hideOnShare, true);
    assert.equal((await put({ language: "en" })).status, 400);
    assert.equal((await put({ idleHours: 720 })).body.idleHours, 720);
  } finally {
    close();
  }
});
