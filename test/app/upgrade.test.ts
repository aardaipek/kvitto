// A database and a backup made by version 0.8.0 open with nothing lost.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Store } from "../../src/app/store.js";
import { buildReceipt } from "../../src/receipt.js";
import { FIXTURE_0_8_0 as old } from "./fixture-0.8.0.js";

function write(path: string) {
  const db = new DatabaseSync(path);
  for (const sql of old.schema) db.exec(sql as string);
  for (const [table, rows] of Object.entries(old.tables))
    for (const row of rows as Record<string, SQLInputValue>[]) {
      const columns = Object.keys(row);
      db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => "?")})`).run(...Object.values(row));
    }
  db.exec(`PRAGMA user_version = ${old.userVersion}; PRAGMA application_id = ${old.applicationId}`);
  db.close();
}

const totals = (store: Store) =>
  store.all().map((p) => {
    const r = buildReceipt(p, { now: new Date(0), idleHours: 24 });
    return [r.sessionId, r.title, r.totals.tokens, r.totals.costUsd, r.durationMs, p.undetailedUsd];
  });

test("data written by 0.8.0 opens, and its backup restores", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kvitto-old-"));
  write(join(dir, "receipts.db"));
  write(join(dir, "backup.db"));
  const store = await Store.open(join(dir, "receipts.db"));
  assert.equal(store.count(), 2);
  assert.deepEqual(totals(store), old.totals);
  assert.deepEqual(store.settings(), { idleHours: 48, hideOnShare: false });
  assert.equal(store.meta("lastCollectedMs"), "1767225600000");
  assert.equal(await store.restoreFrom(join(dir, "backup.db")), 2);
  assert.deepEqual(totals(store), old.totals);
  store.close();
});
