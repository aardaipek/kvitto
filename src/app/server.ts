/** The app in the container: a JSON API for the CLI and the collector on this computer, and the page in a browser. */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appName } from "../apps.js";
import { worthKeeping } from "../collector/collect.js";
import { Invalid, readPayload } from "../contract.js";
import { buildReceipt } from "../receipt.js";
import type { ReceiptView } from "../share.js";
import {
  DEFAULTS,
  IDLE_HOURS_MAX,
  IDLE_HOURS_MIN,
  parseSetting,
  settingText,
  type Settings,
} from "../settings.js";
import { computeStats, PERIODS, type Period } from "../stats.js";
import { APP_VERSION, CONTRACT } from "../version.js";
import { loadAssets, Sessions } from "./browser.js";
import type { Store } from "./store.js";

export interface ServerOptions {
  store: Store;
  /** SHA-256 (hex) of the key. The key itself is not in the container. */
  keyHash: string;
  /** The port on this computer, as the client writes it in Host. */
  publicPort: number;
  /** Where backup and restore put their working files. */
  workDir: string;
  maxBody?: number;
  /** The page's files. Absent: no page is served. */
  webDir?: string;
  /** The clock of codes and sessions. */
  now?: () => number;
}

/** All a browser session may ask for: reading, and changing the settings. Data goes in and out with the key only. */
const BROWSER_ROUTES = new Set([
  "GET /v1/status",
  "GET /v1/list",
  "GET /v1/receipt",
  "GET /v1/stats",
  "GET /v1/settings",
  "PUT /v1/settings",
]);

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function body(request: IncomingMessage, max: number): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Refusal(413, "too large");
    parts.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch {
    throw new Refusal(400, "not JSON");
  }
}

export function createApp(options: ServerOptions): Server {
  const { store, publicPort, workDir } = options;
  const expected = Buffer.from(options.keyHash, "hex");
  const max = options.maxBody ?? 1 << 29;
  const hosts = [`127.0.0.1:${publicPort}`, `localhost:${publicPort}`];
  mkdirSync(workDir, { recursive: true });
  const sessions = new Sessions(publicPort, options.now);
  const assets = loadAssets(options.webDir, fileURLToPath(new URL("..", import.meta.url)));

  /**
   * Who is asking: the CLI and collector with the key, a page with a session cookie, or anyone, for what holds no data.
   */
  function guard(request: IncomingMessage, path: string): "key" | "browser" | "public" {
    const { host, origin, authorization } = request.headers;
    // Against DNS rebinding: only our own address.
    if (!hosts.includes(host ?? "")) throw new Refusal(403, "wrong host");
    // No other page may ask anything. No permission for one is ever given (no CORS headers).
    if (origin !== undefined && origin !== `http://${host}`) throw new Refusal(403, "origin not allowed");
    const write = request.method !== "GET";
    const json = () => {
      if (!/^application\/json\b/.test(request.headers["content-type"] ?? "")) throw new Refusal(415, "JSON only");
    };
    if (authorization !== undefined) {
      // The key is never given to a browser, and a browser always sends an Origin with what it writes.
      if (origin !== undefined) throw new Refusal(403, "origin not allowed");
      const given = /^Bearer ([A-Za-z0-9_-]+)$/.exec(authorization)?.[1];
      const hash = createHash("sha256")
        .update(given ?? "")
        .digest();
      if (!given || expected.length !== hash.length || !timingSafeEqual(hash, expected))
        throw new Refusal(401, "key required");
      if (write) json();
      return "key";
    }
    if (!write && (path === "/open" || assets.has(path))) return "public";
    if (!BROWSER_ROUTES.has(`${request.method} ${path}`) || !sessions.holds(request.headers.cookie))
      throw new Refusal(401, "key required");
    const site = request.headers["sec-fetch-site"];
    // Another port on this computer is "same-site": only our own page is "same-origin".
    if (site !== undefined && site !== "same-origin") throw new Refusal(403, "origin not allowed");
    // A same-origin read has no Origin, so the browser's own word for it is needed. A write must name its Origin.
    if (origin === undefined && (write || site === undefined)) throw new Refusal(403, "origin not allowed");
    if (write) json();
    return "browser";
  }

  const idleAsked = (query: URLSearchParams): number => {
    const asked = query.get("idle");
    if (asked === null) return store.settings().idleHours;
    const parsed = parseSetting("idleHours", asked);
    if (parsed === null)
      throw new Refusal(400, `idle-hours must be a whole number from ${IDLE_HOURS_MIN} to ${IDLE_HOURS_MAX}`);
    return parsed;
  };

  async function route(request: IncomingMessage, response: ServerResponse, url: URL): Promise<unknown> {
    const query = url.searchParams;
    switch (`${request.method} ${url.pathname}`) {
      case "POST /v1/open-code":
        await body(request, 1000);
        return { code: sessions.newCode() };
      case "GET /v1/status":
        return {
          contract: CONTRACT,
          version: APP_VERSION,
          receipts: store.count(),
          lastCollectedMs: Number(store.meta("lastCollectedMs")) || null,
        };
      case "GET /v1/fingerprints":
        return store.fingerprints();
      case "POST /v1/receipts": {
        const sent = (await body(request, max)) as { contract?: unknown; receipt?: unknown };
        if (sent?.contract !== CONTRACT) throw new Refusal(409, "contract version mismatch");
        return { outcome: store.put(readPayload(sent.receipt)) };
      }
      case "POST /v1/collected":
        await body(request, 1000);
        store.setMeta("lastCollectedMs", String(Date.now()));
        return {};
      case "GET /v1/find":
        return store.find(query.get("id") ?? "").slice(0, 20);
      case "GET /v1/receipt": {
        const session = store.get(query.get("provider") ?? "", query.get("id") ?? "");
        if (!session) throw new Refusal(404, "no such receipt");
        const made: ReceiptView = {
          ...buildReceipt(session, { now: new Date(), idleHours: idleAsked(query) }),
          provider: session.provider,
          app: appName(session.provider),
          lastActivityMs: session.lastActivityMs,
        };
        return made;
      }
      case "GET /v1/list": {
        const idleHours = idleAsked(query);
        // A session that was opened and never used has nothing to show.
        const all = store.all().filter(worthKeeping);
        const limit = Math.max(0, Math.trunc(Number(query.get("limit") ?? 0))) || all.length;
        return {
          count: all.length,
          rows: all.slice(0, limit).map((session) => {
            const r = buildReceipt(session, { now: new Date(), idleHours });
            return {
              provider: session.provider,
              app: appName(session.provider),
              sessionId: r.sessionId,
              title: r.title,
              lastActivityMs: session.lastActivityMs,
              state: r.state,
              totalUsd: r.totals.costUsd,
              totalFrom: r.totalFrom,
              // As in statistics: `unknown` with `known` is a minimum, without it nothing.
              known: r.totals.costUsd !== null,
              unknown: r.totals.costUsd === null || !!r.partial,
              tokens: r.totals.tokens,
              durationMs: r.durationMs,
              undetailedUsd: session.undetailedUsd,
            };
          }),
        };
      }
      case "GET /v1/stats": {
        const period = query.get("period") as Period;
        if (!PERIODS.includes(period)) throw new Refusal(400, "unknown period");
        try {
          return computeStats(store.all(), period, query.get("tz") || "UTC");
        } catch (error) {
          if (error instanceof RangeError) throw new Refusal(400, "unknown time zone");
          throw error;
        }
      }
      case "GET /v1/settings":
        return store.settings();
      case "PUT /v1/settings": {
        const sent = (await body(request, 1000)) as Record<string, unknown>;
        if (!sent || typeof sent !== "object" || Array.isArray(sent)) throw new Refusal(400, "unknown setting");
        // All or nothing: every value is checked before any is stored.
        const accepted: [keyof Settings, Settings[keyof Settings]][] = [];
        for (const [key, value] of Object.entries(sent)) {
          if (!Object.hasOwn(DEFAULTS, key)) throw new Refusal(400, "unknown setting");
          // Only plain values are turned into text: an object can carry its own, broken, way of doing that.
          const parsed = ["string", "number", "boolean"].includes(typeof value)
            ? parseSetting(key as keyof Settings, settingText(value as never))
            : null;
          if (parsed === null)
            throw new Refusal(
              400,
              key === "idleHours"
                ? `idle-hours must be a whole number from ${IDLE_HOURS_MIN} to ${IDLE_HOURS_MAX}`
                : "value not allowed",
            );
          accepted.push([key as keyof Settings, parsed]);
        }
        for (const [key, value] of accepted) store.setSetting(key, value);
        return store.settings();
      }
      case "GET /v1/backup": {
        const path = join(workDir, `backup-${randomUUID()}.db`);
        try {
          await store.backupTo(path);
          const bytes = readFileSync(path);
          response.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length });
          response.end(bytes);
        } finally {
          rmSync(path, { force: true });
        }
        return undefined;
      }
      case "POST /v1/restore": {
        const sent = (await body(request, max)) as { database?: unknown };
        if (typeof sent?.database !== "string") throw new Refusal(400, "no database");
        const path = join(workDir, `restore-${randomUUID()}.db`);
        try {
          writeFileSync(path, Buffer.from(sent.database, "base64"), { mode: 0o600 });
          return { receipts: await store.restoreFrom(path) };
        } finally {
          for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
        }
      }
      default:
        throw new Refusal(404, "not found");
    }
  }

  // One request at a time: restore and backup await, and nothing may write between their steps.
  let queue: Promise<unknown> = Promise.resolve();
  const headers = {
    "cache-control": "no-store",
    "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
  const server = createServer((request, response) => {
    const answer = (status: number, value: unknown) => {
      response.writeHead(status, { ...headers, "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const failed = (error: unknown) => {
      if (error instanceof Refusal) return answer(error.status, { error: error.message });
      if (error instanceof Invalid) return answer(400, { error: error.message });
      // Nothing from the request is logged: it can hold titles, ids, a code or a cookie.
      console.error("request failed:", error instanceof Error ? error.name : "unknown");
      answer(500, { error: "internal error" });
    };
    let url: URL;
    let who: ReturnType<typeof guard>;
    try {
      url = new URL(request.url ?? "/", "http://app");
      who = guard(request, url.pathname);
    } catch (error) {
      request.resume();
      return failed(error instanceof Refusal ? error : new Refusal(400, "bad request"));
    }
    // The page's files hold no data, and the key is not needed for them.
    const asset = request.method === "GET" ? assets.get(url.pathname) : undefined;
    if (asset) {
      response.writeHead(200, { ...headers, "content-type": asset.type, "cache-control": asset.cache });
      return void response.end(asset.body);
    }
    if (who === "public") {
      // The code leaves the address bar with the redirect. A bad one gets the same page, which says it has expired.
      const cookie = sessions.redeem(url.searchParams.get("code") ?? "");
      response.writeHead(303, { ...headers, location: "/", ...(cookie ? { "set-cookie": cookie } : {}) });
      return void response.end();
    }
    const handle = async () => {
      try {
        const value = await route(request, response, url);
        if (value !== undefined) answer(200, value);
      } catch (error) {
        request.resume();
        failed(error);
      }
    };
    // The status only reads; it must not wait behind a long request, or the app would look unreachable.
    if (request.method === "GET" && url.pathname === "/v1/status") void handle();
    else queue = queue.then(handle);
  });
  server.requestTimeout = 60_000;
  return server;
}
