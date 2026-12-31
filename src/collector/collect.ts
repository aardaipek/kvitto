/** Reads session logs on this computer and hands the computed receipts to the app. */
import { Unreachable, type Api } from "../client/api.js";
import { toPayload, type Receipted } from "../contract.js";
import { PRICES_CHECKED_ON } from "../pricing.js";
import type { ProviderAdapter, SessionRef } from "../types.js";
import { COLLECTOR_VERSION, CONTRACT } from "../version.js";
import type { FileStat } from "./boundary.js";
import type { Outcome } from "../app/store.js";

export interface Reading {
  payload: Receipted;
  /** false: a file changed while it was read, so it is not sent. */
  stable: boolean;
}

export function read(adapter: ProviderAdapter, ref: SessionRef, root: string, tries = 2): Reading {
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    const session = adapter.readSession(ref, root);
    if (session.stable || attempt >= tries)
      return { payload: toPayload(session, adapter.id, started), stable: session.stable };
  }
}

export const send = (api: Api, payload: Receipted) =>
  api.json<{ outcome: Outcome }>("POST", "/v1/receipts", { contract: CONTRACT, receipt: payload }).then((r) => r.outcome);

/** Whether there is anything to keep: a call, a cost, or something that could not be read. */
export const worthKeeping = (p: Pick<Receipted, "calls" | "providerCostUsd" | "complete">) =>
  p.calls.length > 0 || (p.providerCostUsd ?? 0) > 0 || !p.complete;

export interface Fingerprint {
  provider: string;
  sessionId: string;
  files: (FileStat & { own: boolean })[];
  complete: boolean;
  missingSource: boolean;
  collectorVersion: number;
  priceVersion: string;
}

const same = (a: FileStat | undefined, b: FileStat) => a !== undefined && a.size === b.size && a.mtimeMs === b.mtimeMs;

/** Whether the stored reading still matches the files, without reading them. */
export function upToDate(stored: Fingerprint, own: FileStat[], index: () => Map<string, FileStat>): boolean {
  if (stored.collectorVersion !== COLLECTOR_VERSION || stored.priceVersion !== PRICES_CHECKED_ON) return false;
  if (stored.missingSource) return false;
  const before = new Map(stored.files.filter((f) => f.own).map((f) => [f.id, f]));
  if (before.size !== own.length || !own.every((f) => same(before.get(f.id), f))) return false;
  // A source that is gone changes nothing: its calls are already left out.
  return stored.files.every((f) => f.own || !index().has(f.id) || same(index().get(f.id), f));
}

export interface ScanResult {
  found: number;
  stored: number;
  unchanged: number;
  empty: number;
  /** Still being written: left for the next scan. */
  unstable: number;
  /** Stored, keeping what the logs no longer give. */
  merged: number;
  failed: number;
}

export async function scan(api: Api, adapter: ProviderAdapter, root: string): Promise<ScanResult> {
  const prints = await api.json<Fingerprint[]>("GET", "/v1/fingerprints");
  const stored = new Map(prints.filter((p) => p.provider === adapter.id).map((p) => [p.sessionId, p]));
  let files: Map<string, FileStat> | undefined;
  const index = () => (files ??= adapter.fileIndex(root));
  const newest = new Map<string, SessionRef>();
  for (const ref of adapter.listSessions(root)) if (!newest.has(ref.id)) newest.set(ref.id, ref);

  const result: ScanResult = { found: newest.size, stored: 0, unchanged: 0, empty: 0, unstable: 0, merged: 0, failed: 0 };
  // Oldest first, so a session is stored before the ones copied from it.
  for (const ref of [...newest.values()].reverse()) {
    try {
      const before = stored.get(ref.id);
      if (before && upToDate(before, adapter.ownFiles(ref, root), index)) {
        result.unchanged++;
        continue;
      }
      const reading = read(adapter, ref, root);
      if (!reading.stable) result.unstable++;
      else if (!before && !worthKeeping(reading.payload)) result.empty++;
      else {
        const outcome = await send(api, reading.payload);
        if (outcome === "stored") result.stored++;
        else if (outcome === "merged") result.merged++;
        // Refused as older than what is stored: nothing changed.
        else result.unchanged++;
      }
    } catch (error) {
      // One damaged session does not stop the others; a lost connection does.
      if (error instanceof Unreachable) throw error;
      result.failed++;
    }
  }
  await api.json("POST", "/v1/collected", {});
  return result;
}
