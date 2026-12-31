/**
 * The collector's read boundary. Session ids and log paths are untrusted input: only regular .jsonl files whose real
 * path is inside the log folder are opened, and reading is limited.
 */
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Set well above what a long session needs. A session over a limit is saved as incomplete. */
export const LIMITS = {
  fileBytes: 1 << 30,
  lineBytes: 64 << 20,
  files: 500,
  totalBytes: 2 * (1 << 30),
  millis: 30_000,
};
export type Limits = typeof LIMITS;

export const validSessionId = (id: string): boolean => /^[A-Za-z0-9_-]{1,128}$/.test(id);

export interface FileStat {
  /** A digest of the path inside the project folder, so a moved session keeps it. The path never leaves this computer. */
  id: string;
  size: number;
  mtimeMs: number;
}

export interface FileMark extends FileStat {
  /** A file of this session, not of one it was copied from. */
  own: boolean;
  /** Digest of the bytes that were read. */
  hash: string;
}

export class Refused extends Error {}

export class Reader {
  readonly marks = new Map<string, FileMark & { path: string }>();
  limitHit = false;
  private bytes = 0;
  private files = 0;
  private readonly deadline: number;
  private readonly realRoot: string;

  constructor(
    private readonly root: string,
    private readonly limits: Limits = LIMITS,
  ) {
    this.realRoot = realpathSync(root);
    this.deadline = Date.now() + limits.millis;
  }

  /** Stat of a file that may be read. Throws Refused for anything outside the folder. */
  stat(path: string): FileStat & { real: string; dev: number; ino: number } {
    const real = realpathSync(path);
    if (!real.startsWith(this.realRoot + sep)) throw new Refused("outside the log folder");
    const stats = statSync(real);
    if (!stats.isFile() || !real.endsWith(".jsonl")) throw new Refused("not a log file");
    const name = relative(this.root, path).split(sep).slice(1).join("/");
    const id = createHash("sha256").update(name).digest("hex").slice(0, 32);
    return { id, size: stats.size, mtimeMs: stats.mtimeMs, real, dev: stats.dev, ino: stats.ino };
  }

  /**
   * Calls `take` for every line, with null for one over the limit. False: a limit was passed and the file was not read
   * to its end.
   */
  lines(path: string, own: boolean, take: (line: string | null) => void): boolean {
    const checked = this.stat(path);
    if (++this.files > this.limits.files || checked.size > this.limits.fileBytes) {
      this.limitHit = true;
      return false;
    }
    let whole = true;
    const fd = openSync(checked.real, "r");
    try {
      const opened = fstatSync(fd);
      if (opened.dev !== checked.dev || opened.ino !== checked.ino) throw new Refused("the file was replaced");
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(1 << 20);
      // Pieces of the current line, decoded only when it ends.
      let parts: Buffer[] = [];
      let length = 0;
      let size = 0;
      const end = (tail: Buffer) => {
        if (length + tail.length > this.limits.lineBytes) {
          this.limitHit = true;
          take(null);
        } else take(Buffer.concat([...parts, tail]).toString("utf8"));
        parts = [];
        length = 0;
      };
      for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) {
        size += n;
        this.bytes += n;
        const chunk = buffer.subarray(0, n);
        hash.update(chunk);
        let start = 0;
        for (let stop = chunk.indexOf(10); stop >= 0; stop = chunk.indexOf(10, start)) {
          end(chunk.subarray(start, stop));
          start = stop + 1;
        }
        length += n - start;
        if (length > this.limits.lineBytes) this.limitHit = true;
        else parts.push(Buffer.from(chunk.subarray(start)));
        if (size > this.limits.fileBytes || this.bytes > this.limits.totalBytes || Date.now() > this.deadline) {
          this.limitHit = true;
          whole = false;
          break;
        }
      }
      if (length) end(Buffer.alloc(0));
      this.marks.set(checked.id, {
        id: checked.id,
        own,
        size,
        mtimeMs: checked.mtimeMs,
        hash: hash.digest("hex"),
        path,
      });
    } finally {
      closeSync(fd);
    }
    return whole;
  }

  /** Whether every file read is still as it was. */
  unchanged(): boolean {
    for (const mark of this.marks.values()) {
      try {
        const now = this.stat(mark.path);
        if (now.size !== mark.size || now.mtimeMs !== mark.mtimeMs) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
}

/** .jsonl files under `dir`, without following linked folders. `blocked`: a folder could not be listed. */
export function logFiles(dir: string): { files: string[]; blocked: boolean } {
  const files: string[] = [];
  let blocked = false;
  const walk = (at: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") blocked = true;
      return;
    }
    for (const entry of entries) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        if (depth < 4) walk(path, depth + 1);
        else blocked = true;
      } else if (entry.name.endsWith(".jsonl")) files.push(path);
    }
  };
  walk(dir, 0);
  return { files: files.sort(), blocked };
}
