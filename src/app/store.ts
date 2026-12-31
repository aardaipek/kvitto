import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { Invalid, readPayload, type Receipted } from "../contract.js";
import { undetailedUsd } from "../receipt.js";
import { DEFAULTS, parseSetting, settingText, type Settings } from "../settings.js";
import { clean } from "../text.js";
import type { Call } from "../types.js";
import { covers, fuller, holdsMore, merge } from "./merge.js";

/**
 * Written into the database file, so a restore can tell this app's backups from other SQLite files. Never change it:
 * backups carrying it would be refused.
 */
export const APPLICATION_ID = 0x41495243;

/** One entry per schema version, applied in order. */
export const MIGRATIONS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE receipts (
     provider TEXT NOT NULL, session_id TEXT NOT NULL, title TEXT, title_source TEXT,
     answered INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, last_activity_at INTEGER, duration_ms INTEGER,
     provider_cost_usd REAL, undetailed_usd REAL NOT NULL, warnings TEXT NOT NULL, fingerprint TEXT NOT NULL, complete INTEGER NOT NULL,
     collector_version INTEGER NOT NULL, price_version TEXT NOT NULL, read_started_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY (provider, session_id)
   );
   CREATE TABLE calls (
     provider TEXT NOT NULL, session_id TEXT NOT NULL, call_id TEXT NOT NULL, at INTEGER, model TEXT NOT NULL,
     message_index INTEGER NOT NULL, fresh INTEGER, write5m INTEGER, write1h INTEGER, read INTEGER, output INTEGER,
     write_unknown INTEGER NOT NULL, cost_read_usd REAL, cost_other_usd REAL,
     PRIMARY KEY (provider, session_id, call_id)
   );
   CREATE INDEX calls_by_id ON calls (provider, call_id);`,
];

export type Outcome =
  | "stored"
  /** Stored, keeping what only the earlier reading had. */
  | "merged"
  | "unchanged"
  | "rejected-older";

const TABLES = ["meta", "settings", "receipts", "calls"];

/** Every table and index with its columns, to compare a backup's with ours. */
const shape = (db: DatabaseSync) =>
  JSON.stringify(
    db
      .prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name")
      .all()
      .map((row) => [row.type, row.name, row.sql]),
  );

export interface StoredReceipt extends Receipted {
  /** Cost in the total that no call accounts for. */
  undetailedUsd: number;
}

/** Everything about a reading that would change what is stored. */
const contentOf = (p: Receipted) =>
  // Keys sorted: the order they were built in says nothing.
  JSON.stringify({ ...p, readStartedMs: 0 }, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );

export class Store {
  private shared: Map<string, Map<string, Call | null>> | undefined;

  private constructor(
    private readonly db: DatabaseSync,
    private readonly dir: string,
    private readonly version: number,
  ) {}

  static async open(path: string, migrations: string[] = MIGRATIONS): Promise<Store> {
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF;");
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (version > migrations.length) throw new Error("the database is newer than this app; update the app");
    if (version > 0 && version < migrations.length) {
      // A copy of the data as it was, before the schema changes.
      mkdirSync(join(dir, "backups"), { recursive: true });
      const copy = join(dir, "backups", `before-schema-${migrations.length}.db`);
      rmSync(copy, { force: true });
      await backup(db, copy);
    }
    for (let i = version; i < migrations.length; i++) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(migrations[i]!);
        db.exec(`PRAGMA user_version = ${i + 1}`);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
    return new Store(db, dir, migrations.length);
  }

  close() {
    this.db.close();
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    this.shared = undefined;
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      // Whatever was worked out before or during the write is stale now.
      this.shared = undefined;
    }
  }

  /**
   * Stores one reading of a session, in one transaction. The order in which readings arrive decides nothing: they are
   * ordered by when they started, and merged as described in merge.ts. Of two readings of the same files the newer
   * versions, then the later start, win.
   *
   * Only one kind of reading may lower stored counts: a complete one that covers every stored file, from a newer
   * collector, which may count better. The database is copied before that collector writes for the first time.
   */
  put(incoming: Receipted): Outcome {
    this.keepCopyBeforeCollector(incoming.collectorVersion);
    return this.transaction(() => {
      // Only the app may say that something was kept. Every call is stored: which receipt counts it is decided when
      // it is read, so `copied` says nothing here.
      const payload = { ...incoming, copied: [], keptFromEarlier: false };
      const found = this.raw(incoming.provider, incoming.sessionId);
      if (found) return this.replaceOrMerge(found, payload);
      this.write(payload);
      return "stored";
    });
  }

  private replaceOrMerge(stored: Receipted, payload: Receipted): Outcome {
    if (contentOf(payload) === contentOf(stored)) {
      this.seenAgain(payload, stored);
      return "unchanged";
    }
    // Late: it started before the stored one did, or an older collector or price table made it.
    const late =
      payload.readStartedMs < stored.readStartedMs ||
      payload.collectorVersion < stored.collectorVersion ||
      payload.priceVersion < stored.priceVersion;
    const loses = holdsMore(stored, payload) || !covers(payload, stored);
    // A later reading replaces the stored one when it loses nothing; a newer collector's whole one may also lower.
    const replaces =
      !late &&
      (!loses || (payload.complete && covers(payload, stored) && payload.collectorVersion > stored.collectorVersion));
    const next = replaces ? payload : late ? merge(payload, stored) : merge(stored, payload);

    if (contentOf(next) === contentOf(stored)) {
      if (late) return "rejected-older";
      this.seenAgain(payload, stored);
      return "unchanged";
    }
    this.write(next);
    return next.keptFromEarlier ? "merged" : "stored";
  }

  /** The same content read later: the receipt is as current as that, so a reading started in between counts as late. */
  private seenAgain(payload: Receipted, stored: Receipted) {
    if (payload.readStartedMs <= stored.readStartedMs) return;
    this.db
      .prepare("UPDATE receipts SET read_started_at = ? WHERE provider = ? AND session_id = ?")
      .run(payload.readStartedMs, payload.provider, payload.sessionId);
  }

  /** Once per collector version that is newer than any that has written here. */
  private keepCopyBeforeCollector(version: number) {
    const stored = this.db.prepare("SELECT max(collector_version) AS v FROM receipts").get()!.v as number | null;
    const highest = Math.max(stored ?? 0, Number(this.meta("collectorVersion") ?? 0));
    if (version <= highest) return;
    if (stored !== null) {
      mkdirSync(join(this.dir, "backups"), { recursive: true });
      const copy = join(this.dir, "backups", `before-collector-${version}-${Date.now()}.db`);
      rmSync(`${copy}.part`, { force: true });
      this.db.prepare("VACUUM INTO ?").run(`${copy}.part`);
      renameSync(`${copy}.part`, copy);
    }
    this.setMeta("collectorVersion", String(version));
  }

  /**
   * The calls that sessions derived from one another both hold: each counts once, in the one copied the fewest times
   * (then by session id), with the fullest counts any of them has. Sessions that no source links are never copies of
   * each other, whatever ids they share. Per session: the call to count instead of its own, or null when another does.
   * Worked out once for the whole database, until the next write.
   */
  private copies(): Map<string, Map<string, Call | null>> {
    if (this.shared) return this.shared;
    const sources = new Map<string, string[]>();
    for (const row of this.db.prepare("SELECT provider, session_id, warnings FROM receipts").all()) {
      const from: string[] = JSON.parse(row.warnings as string).sources;
      sources.set(`${row.provider}\0${row.session_id}`, from.map((id) => `${row.provider}\0${id}`));
    }
    // Join each session with its sources, stored or not: two forks of a session that is gone are still copies.
    const parent = new Map<string, string>();
    const root = (key: string): string => {
      const up = parent.get(key) ?? key;
      return up === key ? key : root(up);
    };
    for (const [key, from] of sources)
      for (const source of from) if (root(source) !== root(key)) parent.set(root(source), root(key));
    const families = new Map<string, string[]>();
    for (const key of sources.keys()) families.set(root(key), [...(families.get(root(key)) ?? []), key]);

    /** How many sessions this one was copied from, directly or not. */
    const rank = (key: string) => {
      const found = new Set([key]);
      for (const next of found) for (const source of sources.get(next) ?? []) found.add(source);
      return found.size - 1;
    };
    this.shared = new Map();
    for (const family of families.values()) {
      if (family.length < 2) continue;
      const ranks = new Map(family.map((key) => [key, rank(key)]));
      family.sort((a, b) => ranks.get(a)! - ranks.get(b)! || (a < b ? -1 : 1));
      const holders = new Map<string, { key: string; call: Call }[]>();
      for (const key of family) {
        const [provider, sessionId] = key.split("\0") as [string, string];
        for (const call of this.calls(provider, sessionId)) {
          // An id made up from a line number says nothing about another session.
          if (call.id.startsWith("line-")) continue;
          holders.set(call.id, [...(holders.get(call.id) ?? []), { key, call }]);
        }
      }
      for (const [id, [owner, ...others]] of holders) {
        if (!others.length) continue;
        for (const { key } of [owner!, ...others])
          if (!this.shared.has(key)) this.shared.set(key, new Map());
        const counts = others.reduce((call, other) => fuller(call, other.call), owner!.call);
        this.shared.get(owner!.key)!.set(id, { ...counts, turn: owner!.call.turn });
        for (const { key } of others) this.shared.get(key)!.set(id, null);
      }
    }
    return this.shared;
  }

  /** The receipt as it counts, which depends on what is stored, not on the order it was stored in. */
  private view(payload: Receipted): Receipted {
    const copies = this.copies().get(`${payload.provider}\0${payload.sessionId}`);
    const calls = payload.calls.flatMap((call) => {
      const counted = copies?.get(call.id);
      return counted === undefined ? [call] : counted ? [counted] : [];
    });
    return {
      ...payload,
      calls,
      // Receipts written by 0.4.0 and earlier left the copies out and only counted them.
      sharedCalls: Math.max(payload.sharedCalls, payload.calls.length - calls.length),
      missingSource: this.stillMissing(payload.provider, payload),
    };
  }

  private write(p: Receipted) {
    const warnings = {
      unreadableLines: p.unreadableLines,
      unreadableFiles: p.unreadableFiles,
      sharedCalls: p.sharedCalls,
      missingSource: p.missingSource,
      limitHit: p.limitHit,
      sources: p.sources,
      neededSources: p.neededSources,
      keptFromEarlier: p.keptFromEarlier,
      providerRecord: p.providerRecord,
    };
    this.db.prepare("DELETE FROM calls WHERE provider = ? AND session_id = ?").run(p.provider, p.sessionId);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO receipts (provider, session_id, title, title_source, answered, last_activity_at,
           duration_ms, provider_cost_usd, undetailed_usd, warnings, fingerprint, complete, collector_version, price_version,
           read_started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        p.provider,
        p.sessionId,
        p.title,
        p.titleSource,
        Number(p.answered),
        p.lastActivityMs,
        p.durationMs,
        p.providerCostUsd,
        undetailedUsd(p),
        JSON.stringify(warnings),
        JSON.stringify(p.files),
        Number(p.complete),
        p.collectorVersion,
        p.priceVersion,
        p.readStartedMs,
        Date.now(),
      );
    const insert = this.db.prepare(
      `INSERT INTO calls (provider, session_id, call_id, at, model, message_index, fresh, write5m, write1h, read,
         output, write_unknown, cost_read_usd, cost_other_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const call of p.calls)
      insert.run(
        p.provider,
        p.sessionId,
        call.id,
        call.timeMs,
        call.model,
        call.turn,
        call.tokens?.fresh ?? null,
        call.tokens?.write5m ?? null,
        call.tokens?.write1h ?? null,
        call.tokens?.read ?? null,
        call.tokens?.output ?? null,
        call.writeDurationUnknown,
        call.cost?.read ?? null,
        call.cost?.rest ?? null,
      );
  }

  private calls(provider: string, sessionId: string): Call[] {
    return this.db
      .prepare("SELECT * FROM calls WHERE provider = ? AND session_id = ? ORDER BY rowid")
      .all(provider, sessionId)
      .map((c: Record<string, any>) => ({
        id: c.call_id,
        // A restored backup may hold anything.
        model: clean(c.model),
        // Not stored: the price was worked out from them when the session was read.
        speed: null,
        region: null,
        webSearches: 0,
        timeMs: c.at,
        turn: c.message_index,
        writeDurationUnknown: c.write_unknown,
        tokens:
          c.fresh === null
            ? null
            : { fresh: c.fresh, write5m: c.write5m, write1h: c.write1h, read: c.read, output: c.output },
        cost: c.cost_read_usd === null ? null : { read: c.cost_read_usd, rest: c.cost_other_usd },
      }));
  }

  /** Rows were checked when they came in: by the server, or by restoreFrom. */
  private fromRow(row: Record<string, any>): Receipted {
    const warnings = JSON.parse(row.warnings);
    return {
      // Not written by 0.4.0 and earlier.
      providerRecord: null,
      ...warnings,
      provider: row.provider,
      sessionId: row.session_id,
      title: row.title,
      titleSource: row.title_source,
      answered: !!row.answered,
      lastActivityMs: row.last_activity_at,
      durationMs: row.duration_ms,
      providerCostUsd: row.provider_cost_usd,
      files: JSON.parse(row.fingerprint),
      complete: !!row.complete,
      collectorVersion: row.collector_version,
      priceVersion: row.price_version,
      readStartedMs: row.read_started_at,
      copied: [],
      calls: this.calls(row.provider, row.session_id),
    };
  }

  get(provider: string, sessionId: string): Receipted | undefined {
    const stored = this.raw(provider, sessionId);
    return stored && this.view(stored);
  }

  /** The receipt with every call stored for it. */
  private raw(provider: string, sessionId: string): Receipted | undefined {
    const row = this.db.prepare("SELECT * FROM receipts WHERE provider = ? AND session_id = ?").get(provider, sessionId);
    return row && this.fromRow(row);
  }

  /** Session ids that are `wanted`, or else start with it, newest first. */
  find(wanted: string): { provider: string; sessionId: string }[] {
    const all = this.db
      .prepare("SELECT provider, session_id FROM receipts ORDER BY last_activity_at DESC, session_id")
      .all()
      .map((r) => ({ provider: r.provider as string, sessionId: r.session_id as string }));
    const exact = all.filter((r) => r.sessionId === wanted);
    return exact.length ? exact : all.filter((r) => r.sessionId.startsWith(wanted));
  }

  private rows(): Record<string, any>[] {
    return this.db.prepare("SELECT * FROM receipts ORDER BY last_activity_at DESC, session_id").all();
  }

  /** Every receipt, newest first. */
  all(): StoredReceipt[] {
    return this.rows().map((row) => {
      const view = this.view(this.fromRow(row));
      return { ...view, undetailedUsd: undetailedUsd(view) };
    });
  }

  count(): number {
    return Number(this.db.prepare("SELECT count(*) AS n FROM receipts").get()!.n);
  }

  /** What the collector needs to tell whether a session has to be read again. */
  fingerprints() {
    return this.db
      .prepare(
        "SELECT provider, session_id, fingerprint, complete, collector_version, price_version, warnings FROM receipts",
      )
      .all()
      .map((r) => ({
        provider: r.provider as string,
        sessionId: r.session_id as string,
        files: JSON.parse(r.fingerprint as string),
        complete: !!r.complete,
        missingSource: this.stillMissing(r.provider as string, JSON.parse(r.warnings as string)),
        collectorVersion: r.collector_version as number,
        priceVersion: r.price_version as string,
      }));
  }

  private stillMissing(provider: string, warnings: { missingSource: boolean; neededSources: string[] }): boolean {
    const receipt = this.db.prepare("SELECT 1 FROM receipts WHERE provider = ? AND session_id = ?");
    return !!warnings.missingSource && !warnings.neededSources.every((source) => receipt.get(provider, source));
  }

  meta(key: string): string | null {
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value as string) ?? null;
  }

  setMeta(key: string, value: string) {
    this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  }

  settings(): Settings {
    const settings = { ...DEFAULTS };
    for (const row of this.db.prepare("SELECT key, value FROM settings").all()) {
      if (!Object.hasOwn(DEFAULTS, row.key as string)) continue;
      const key = row.key as keyof Settings;
      // A restored database may hold anything.
      const value = parseSetting(key, settingText(JSON.parse(row.value as string)));
      if (value !== null) Object.assign(settings, { [key]: value });
    }
    return settings;
  }

  setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
    this.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
  }

  /** A consistent copy, taken while the database is in use. */
  async backupTo(path: string): Promise<void> {
    rmSync(path, { force: true });
    await backup(this.db, path);
  }

  /** Replaces all data with a backup's, in one transaction. The data as it was stays in the backups folder. */
  async restoreFrom(path: string): Promise<number> {
    let attached = false;
    try {
      try {
        const source = new DatabaseSync(path, { readOnly: true });
        try {
          source.exec("PRAGMA trusted_schema = OFF");
          if (Number(source.prepare("PRAGMA application_id").get()!.application_id) !== APPLICATION_ID)
            throw new Invalid("not a backup of this app, or one made before backups were marked");
          const version = Number(source.prepare("PRAGMA user_version").get()!.user_version);
          if (version !== this.version) throw new Invalid(`backup of schema ${version}, this app uses ${this.version}`);
          if (source.prepare("PRAGMA integrity_check").get()!.integrity_check !== "ok") throw new Invalid("damaged");
          if (shape(source) !== shape(this.db)) throw new Invalid("its tables are not this app's");
        } finally {
          source.close();
        }
      } catch (error) {
        throw error instanceof Invalid ? error : new Invalid("not a backup of this app");
      }
      mkdirSync(join(this.dir, "backups"), { recursive: true });
      await this.backupTo(join(this.dir, "backups", "before-restore.db"));
      this.db.prepare("ATTACH DATABASE ? AS source").run(path);
      attached = true;
      return this.transaction(() => {
        for (const table of TABLES) {
          this.db.exec(`DELETE FROM main.${table}`);
          this.db.exec(`INSERT INTO main.${table} SELECT * FROM source.${table}`);
        }
        // Every restored row must still be a receipt the app can read.
        this.shared = undefined;
        for (const row of this.rows()) readPayload(this.fromRow(row));
        this.settings();
        return this.count();
      });
    } finally {
      if (attached) this.db.exec("DETACH DATABASE source");
    }
  }
}
