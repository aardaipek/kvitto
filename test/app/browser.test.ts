// The page in a browser: the code that opens it, the cookie, and what neither may do.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createApp } from "../../src/app/server.js";
import { Store } from "../../src/app/store.js";
import { CONTRACT } from "../../src/version.js";
import { payload, assistant, human, simple } from "./fixtures.js";

const KEY = "k".repeat(43);
const OWN = "http://127.0.0.1:4000";
const webDir = fileURLToPath(new URL("../../../web", import.meta.url));

async function app() {
  const dir = mkdtempSync(join(tmpdir(), "kvitto-web-"));
  const store = await Store.open(join(dir, "receipts.db"));
  let time = 1_000_000;
  const server = createApp({
    store,
    keyHash: createHash("sha256").update(KEY).digest("hex"),
    publicPort: 4000,
    workDir: join(dir, "tmp"),
    webDir,
    now: () => time,
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; text: string; headers: IncomingHttpHeaders }>((ok, fail) => {
      const sent = request(
        { host: "127.0.0.1", port, method, path, headers: { host: "127.0.0.1:4000", ...headers } },
        (response) => {
          let text = "";
          response.on("data", (d) => (text += d));
          response.on("end", () => ok({ status: response.statusCode!, text, headers: response.headers }));
        },
      );
      sent.on("error", fail);
      sent.end(body);
    });
  const key = { authorization: `Bearer ${KEY}` };
  const json = { "content-type": "application/json" };
  const code = async () => JSON.parse((await call("POST", "/v1/open-code", { ...key, ...json }, "{}")).text).code as string;
  const cookieFor = async () => (await call("GET", `/open?code=${await code()}`)).headers["set-cookie"]![0]!.split(";")[0]!;
  const close = () => {
    server.closeAllConnections();
    server.close();
    store.close();
  };
  return { call, code, cookieFor, key, json, store, close, later: (ms: number) => (time += ms) };
}

/** What a browser sends with a same-origin read. */
const own = (cookie: string) => ({ cookie, "sec-fetch-site": "same-origin" });

test("a code opens one session, once, and the redirect takes it out of the address", async () => {
  const { call, code, close } = await app();
  try {
    const opened = await code();
    assert.ok(Buffer.from(opened, "base64url").length >= 16);
    // As the system's browser arrives: from nowhere, without an Origin.
    const first = await call("GET", `/open?code=${opened}`, { "sec-fetch-site": "none" });
    assert.equal(first.status, 303);
    assert.equal(first.headers.location, "/");
    assert.match(first.headers["set-cookie"]![0]!, /^kvitto_session_4000=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=43200$/);
    const second = await call("GET", `/open?code=${opened}`);
    assert.deepEqual([second.status, second.headers["set-cookie"]], [303, undefined]);
    for (const path of ["/open", "/open?code=", "/open?code=guess"])
      assert.equal((await call("GET", path)).headers["set-cookie"], undefined, path);
  } finally {
    close();
  }
});

test("an old code and an old session open nothing", async () => {
  const { call, code, cookieFor, later, close } = await app();
  try {
    const old = await code();
    later(60_000);
    assert.equal((await call("GET", `/open?code=${old}`)).headers["set-cookie"], undefined);
    const inTime = await code();
    later(59_999);
    assert.ok((await call("GET", `/open?code=${inTime}`)).headers["set-cookie"]);
    const cookie = await cookieFor();
    later(12 * 3_600_000 - 1);
    assert.equal((await call("GET", "/v1/list", own(cookie))).status, 200);
    later(1);
    assert.equal((await call("GET", "/v1/list", own(cookie))).status, 401);
  } finally {
    close();
  }
});

test("of two requests with one code at the same time, one gets a session", async () => {
  const { call, code, close } = await app();
  try {
    for (let i = 0; i < 20; i++) {
      const opened = await code();
      const both = await Promise.all([1, 2].map(() => call("GET", `/open?code=${opened}`)));
      assert.equal(both.filter((r) => r.headers["set-cookie"]).length, 1);
    }
  } finally {
    close();
  }
});

test("a session reads and changes settings, and nothing else", async () => {
  const { call, cookieFor, json, store, close } = await app();
  try {
    store.put(simple());
    const cookie = await cookieFor();
    for (const path of ["/v1/status", "/v1/list", "/v1/receipt?provider=claude-code&id=s1", "/v1/stats?period=day", "/v1/settings"])
      assert.equal((await call("GET", path, own(cookie))).status, 200, path);
    const write = { ...own(cookie), ...json, origin: OWN };
    assert.equal((await call("PUT", "/v1/settings", write, '{"idleHours":5,"hideOnShare":false}')).status, 200);
    assert.deepEqual(store.settings(), { idleHours: 5, hideOnShare: false });
    assert.equal((await call("PUT", "/v1/settings", write, "null")).status, 400);
    // A value of the wrong type is the sender's mistake, not the app's failure.
    for (const value of ['{"toString":1}', '{"valueOf":1,"toString":1}', "[5]", "null"])
      for (const key of ["idleHours", "hideOnShare"])
        assert.equal((await call("PUT", "/v1/settings", write, `{"${key}":${value}}`)).status, 400, `${key} ${value}`);

    const before = store.count();
    const receipt = JSON.stringify({ contract: CONTRACT, receipt: payload({ "s2.jsonl": [human(0), assistant(1, "b", { out: 1 })] }, "s2") });
    for (const [method, path, body] of [
      ["GET", "/v1/backup"],
      ["POST", "/v1/restore", '{"database":""}'],
      ["POST", "/v1/receipts", receipt],
      ["POST", "/v1/collected", "{}"],
      ["POST", "/v1/open-code", "{}"],
      ["GET", "/v1/fingerprints"],
      ["GET", "/v1/find?id=s"],
      ["PUT", "/v1/status", "{}"],
    ] as const) {
      const refused = await call(method, path, write, body);
      assert.equal(refused.status, 401, `${method} ${path}`);
    }
    assert.equal(store.count(), before);
    assert.equal(store.meta("lastCollectedMs"), null);
  } finally {
    close();
  }
});

test("another page gets nothing with the cookie: Host, Origin and Sec-Fetch-Site", async () => {
  const { call, code, cookieFor, key, json, store, close } = await app();
  try {
    const cookie = await cookieFor();
    const read = async (headers: Record<string, string>) => (await call("GET", "/v1/list", { cookie, ...headers })).status;
    assert.equal(await read({ "sec-fetch-site": "same-origin" }), 200);
    assert.equal(await read({ origin: OWN }), 200);
    assert.equal(await read({ host: "localhost:4000", origin: "http://localhost:4000" }), 200);
    // Without an Origin the browser's own word is needed.
    assert.equal(await read({}), 403);
    for (const site of ["same-site", "cross-site", "none"]) {
      assert.equal(await read({ "sec-fetch-site": site }), 403, site);
      assert.equal(await read({ "sec-fetch-site": site, origin: OWN }), 403, site);
    }
    for (const origin of ["http://127.0.0.1:4001", "http://localhost:4000", "https://127.0.0.1:4000", "https://example.test", "null"])
      assert.equal(await read({ "sec-fetch-site": "same-origin", origin }), 403, origin);
    assert.equal(await read({ "sec-fetch-site": "same-origin", host: "example.test:4000" }), 403);

    const put = async (headers: Record<string, string>) =>
      (await call("PUT", "/v1/settings", { cookie, ...json, ...headers }, '{"idleHours":2}')).status;
    assert.equal(await put({}), 403);
    assert.equal(await put({ "sec-fetch-site": "same-origin" }), 403, "no Origin, no write");
    assert.equal(await put({ origin: "http://127.0.0.1:4001" }), 403);
    assert.equal(await put({ origin: OWN, "content-type": "text/plain" }), 415);
    assert.equal(store.settings().idleHours, 24);

    const opened = await code();
    for (const headers of [{ host: "example.test:4000" }, { origin: "https://example.test" }] as Record<string, string>[]) {
      const refused = await call("GET", `/open?code=${opened}`, headers);
      assert.deepEqual([refused.status, refused.headers["set-cookie"]], [403, undefined]);
    }
    assert.ok((await call("GET", `/open?code=${opened}`)).headers["set-cookie"], "a refused request spends no code");
    // The key never comes from a page.
    assert.equal((await call("GET", "/v1/list", { ...key, cookie, origin: OWN })).status, 403);
    assert.equal((await call("GET", "/v1/list", { cookie: "kvitto_session_4000=guess", "sec-fetch-site": "same-origin" })).status, 401);
  } finally {
    close();
  }
});

test("the page is served with its policy, and only its own files", async () => {
  const { call, close } = await app();
  try {
    for (const [path, type] of [["/", "text/html"], ["/app.js", "text/javascript"], ["/lib/share.js", "text/javascript"], ["/lib/strings.js", "text/javascript"], ["/lib/board.js", "text/javascript"], ["/lib/dots.js", "text/javascript"], ["/lib/product.js", "text/javascript"], ["/favicon.ico", "image/x-icon"]]) {
      const got = await call("GET", path!);
      assert.equal(got.status, 200, path);
      assert.ok(String(got.headers["content-type"]).startsWith(type!), path);
      assert.match(String(got.headers["content-security-policy"]), /^default-src 'self'; frame-ancestors 'none'/);
      assert.equal(got.headers["access-control-allow-origin"], undefined);
    }
    assert.equal((await call("GET", "/", { host: "example.test:4000" })).status, 403);
    for (const path of ["/lib/app/server.js", "/lib/../app/server.js", "/..%2fpackage.json", "/%2e%2e/package.json", "/package.json", "/lib/contract.js"])
      assert.equal((await call("GET", path)).status, 401, path);
    assert.equal((await call("POST", "/", {}, "")).status, 401);
  } finally {
    close();
  }
});

test("the receipt endpoint gives the worked out receipt, and the list says a log was not read whole", async () => {
  const { call, key, store, close } = await app();
  try {
    store.put(payload({ "s1.jsonl": [human(0), assistant(1, "a", { fresh: 1_000_000 }), "{"] }));
    const get = async (path: string) => JSON.parse((await call("GET", path, key)).text);
    const receipt = await get("/v1/receipt?provider=claude-code&id=s1");
    assert.equal(receipt.partial, true);
    assert.equal(receipt.totals.costUsd, 4);
    assert.equal(receipt.app, "Claude Code");
    assert.equal(receipt.provider, "claude-code");
    assert.ok(receipt.lastActivityMs);
    assert.equal(receipt.calls, undefined);
    const [row] = (await get("/v1/list")).rows;
    assert.deepEqual([row.known, row.unknown, row.app], [true, true, "Claude Code"]);
    assert.equal((await call("GET", "/v1/receipt?provider=claude-code&id=s1&idle=0", key)).status, 400);
    assert.equal((await call("GET", "/v1/receipt?provider=claude-code&id=none", key)).status, 404);
  } finally {
    close();
  }
});

test("no code, cookie or key is logged or repeated in an answer", async (t) => {
  const logged: string[] = [];
  for (const method of ["log", "error", "warn", "info", "debug"] as const)
    t.mock.method(console, method, (...args: unknown[]) => void logged.push(args.join(" ")));
  const { call, code, cookieFor, key, store, close } = await app();
  try {
    const cookie = await cookieFor();
    const opened = await code();
    const answers = [
      await call("GET", `/open?code=${opened}`, { origin: "https://example.test" }),
      await call("GET", "/v1/list", { cookie }),
      await call("GET", "/v1/backup", own(cookie)),
    ];
    // A failure inside the app names only its kind.
    store.close();
    answers.push(await call("GET", "/v1/list", { ...key }));
    assert.equal(answers.at(-1)!.status, 500);
    const said = logged.join("\n") + answers.map((a) => a.text + JSON.stringify(a.headers)).join("");
    for (const secret of [KEY, opened, cookie.split("=")[1]!]) assert.ok(!said.includes(secret));
    assert.match(logged.join("\n"), /^request failed: \w+$/);
  } finally {
    try {
      close();
    } catch {
      // The store is already closed.
    }
  }
});
