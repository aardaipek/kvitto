/** The boundary between provider adapters and the core. Nothing outside an adapter knows a log format. */
import type { FileMark, FileStat, Limits } from "./collector/boundary.js";

export type TitleSource = "custom" | "ai" | "prompt";

export interface TokenCounts {
  fresh: number;
  write5m: number;
  write1h: number;
  read: number;
  output: number;
}

export interface Call {
  id: string;
  model: string;
  /** null: the log has this call but its token counts could not be read. Never replaced by zero. */
  tokens: TokenCounts | null;
  /** Cache write tokens whose duration the log does not state (included in write5m for counting). */
  writeDurationUnknown: number;
  speed: string | null;
  region: string | null;
  webSearches: number;
  timeMs: number | null;
  /** Position of the message this call belongs to. Only the order matters. */
  turn: number;
  /** The price worked out when the call was collected (a stored call). Absent: price it now. */
  cost?: CallCost | null;
}

export interface CallCost {
  /** Cost of reading from the cache. */
  read: number;
  /** Everything else: new input, cache writes, output, web searches. */
  rest: number;
}

export interface SessionData {
  sessionId: string;
  title: string | null;
  calls: Call[];
  lastActivityMs: number | null;
  /** Whether the last request got its full answer. */
  answered: boolean;
  unreadableLines: number;
  /** Calls of this session that are counted in another one. A reading has none yet: see `copied`. */
  sharedCalls: number;
  /**
   * Calls of `calls` that the log of a session this one was copied from also holds, so they are counted there. They
   * stay in the reading: a stored receipt decides where a call counts from what is stored when it is read.
   */
  copied: string[];
  /** A session this one was copied from has no log, or not all of it could be read: copies may be counted again. */
  missingSource: boolean;
  /** The provider's own cost figure, only when it is not older than the last call. */
  providerCostUsd: number | null;
  /** Only when there is no current figure: the last one recorded and the calls made after it. */
  providerRecord: { usd: number; later: string[] } | null;
  /** Time the agent worked, without the time it waited for the person. null: it cannot be told from the log. */
  durationMs: number | null;
  /** A file or folder of this session could not be opened. */
  unreadableFiles: number;
  titleSource: TitleSource | null;
  /** Sessions calls may have been copied from, and those that must be found for that. */
  sources: string[];
  neededSources: string[];
  /** Every file the reading used. */
  files: FileMark[];
  /** Reading stopped at a limit. */
  limitHit: boolean;
  /** Set by the app, not by a reading: something here is no longer in the log and was kept from an earlier one. */
  keptFromEarlier?: boolean;
  /** No file changed while it was read. */
  stable: boolean;
}

export interface SessionRef {
  id: string;
  path: string;
  modifiedMs: number;
}

export interface ProviderAdapter {
  readonly id: string;
  /** The app's name as its users know it. */
  readonly name: string;
  defaultRoot(): string;
  /** Newest first. */
  listSessions(root: string): SessionRef[];
  readSession(ref: SessionRef, root: string, limits?: Limits): SessionData;
  /** The session's own files as they are now, without reading them. */
  ownFiles(ref: SessionRef, root: string): FileStat[];
  /** Every session file under the root, by id. */
  fileIndex(root: string): Map<string, FileStat>;
}
