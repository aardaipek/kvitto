/**
 * What the browser gets: a session opened by a code that works once, and the files of the page. Codes and sessions are
 * held in memory only, as hashes: nothing that opens the app is in the database or in a backup, and a restart ends
 * every session.
 */
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

export const CODE_MS = 60_000;
export const SESSION_MS = 12 * 3_600_000;

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export class Sessions {
  private readonly codes = new Map<string, number>();
  private readonly sessions = new Map<string, number>();
  private readonly cookie: string;

  constructor(
    publicPort: number,
    private readonly now: () => number = Date.now,
  ) {
    // Browsers do not keep cookies apart by port: two installations must not overwrite each other's.
    this.cookie = `kvitto_session_${publicPort}`;
  }

  private issue(into: Map<string, number>, lifetime: number): string {
    for (const [key, expires] of into) if (this.now() >= expires) into.delete(key);
    const value = randomBytes(32).toString("base64url");
    into.set(hash(value), this.now() + lifetime);
    return value;
  }

  newCode(): string {
    return this.issue(this.codes, CODE_MS);
  }

  /** The Set-Cookie value for a session, or null: the code is unknown, used or too old. */
  redeem(code: string): string | null {
    const key = hash(code);
    const expires = this.codes.get(key);
    // Taken and removed with nothing in between, so of two requests with one code only one gets a session.
    this.codes.delete(key);
    if (expires === undefined || this.now() >= expires) return null;
    const session = this.issue(this.sessions, SESSION_MS);
    return `${this.cookie}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`;
  }

  holds(cookieHeader: string | undefined): boolean {
    return (cookieHeader ?? "").split(";").some((part) => {
      const [name, value] = part.trim().split("=");
      if (name !== this.cookie || !value) return false;
      const expires = this.sessions.get(hash(value));
      return expires !== undefined && this.now() < expires;
    });
  }
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/** The compiled modules the page shares with the terminal. None of them needs Node. */
export const SHARED_MODULES = ["apps", "board", "dots", "product", "render", "screen", "share", "strings", "text"];

export interface Asset {
  type: string;
  body: Buffer;
  cache: string;
}

/**
 * Every path the page may ask for, read once. A request is only ever looked up here, so no path reaches the disk.
 * `webDir`: the page's files. `codeDir`: the compiled sources, for the shared modules.
 */
export function loadAssets(webDir: string | undefined, codeDir: string): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  if (!webDir) return assets;
  const add = (path: string, file: string) => {
    const type = TYPES[extname(file)];
    if (!type) return;
    // The font does not change; everything else is as new as the app.
    const cache = type === "font/woff2" ? "public, max-age=31536000" : "no-store";
    assets.set(path, { type, body: readFileSync(file), cache });
  };
  for (const entry of readdirSync(webDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    add(file.slice(webDir.replace(/[/\\]+$/, "").length).replaceAll("\\", "/"), file);
  }
  for (const name of SHARED_MODULES) add(`/lib/${name}.js`, join(codeDir, `${name}.js`));
  const index = assets.get("/index.html");
  if (index) assets.set("/", index);
  return assets;
}
