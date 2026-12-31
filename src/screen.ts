/**
 * What the dashboard fetches and when an answer still counts. Kept apart from the page's drawing so that its two
 * promises can be tested without a browser: an answer for a screen already left changes nothing, and no title is
 * shared before the setting has been read again. Imports nothing that needs Node.
 */

export const PAGE = 50;

export const keyOf = (row: { provider: string; sessionId: string }) => `${row.provider}:${row.sessionId}`;

/** How many rows the pages asked for hold. */
export const pageRows = (n: string) => Math.max(PAGE, Math.ceil((Number(n) || PAGE) / PAGE) * PAGE);

/** Each call starts a turn; what it returns tells whether that turn is still the newest one. */
export function latestOnly() {
  let turn = 0;
  return () => {
    const mine = ++turn;
    return () => mine === turn;
  };
}

/** What has been fetched. The page replaces it whole when another view is opened. */
export interface Fetched {
  status: any;
  settings: any;
  list: any;
  limit: number;
  receipts: Map<string, any>;
  stats: Map<string, any>;
  statsFailed: boolean;
}

export const nothingFetched = (): Fetched => ({
  status: null,
  settings: null,
  list: null,
  limit: 0,
  receipts: new Map(),
  stats: new Map(),
  statsFailed: false,
});

/** The screen as the address named it when the fetch began; nothing here is looked up again later. */
export interface Wanted {
  view: string;
  open: string;
  n: string;
  period: string;
  timeZone: string;
  narrow: boolean;
}

/** Gets one answer; rejects with an error that has the response's `status`. */
export type Get = (path: string) => Promise<any>;

async function loadList(get: Get, into: Fetched, limit: number) {
  if (into.list && into.limit >= limit) return;
  const list = await get(`/v1/list?limit=${limit}`);
  // A longer list may have arrived meanwhile.
  if (into.list && into.limit >= limit) return;
  into.list = list;
  into.limit = limit;
}

/** The receipt the home screen shows: the opened one, or on a wide screen the newest. */
export function currentKey(open: string, narrow: boolean, list: any): string {
  if (open) return open;
  return narrow || !list?.rows.length ? "" : keyOf(list.rows[0]);
}

async function loadReceipt(get: Get, into: Fetched, key: string) {
  if (!key || into.receipts.has(key)) return;
  const [provider = "", ...id] = key.split(":");
  try {
    into.receipts.set(key, await get(`/v1/receipt?${new URLSearchParams({ provider, id: id.join(":") })}`));
  } catch (error) {
    // Gone since the list was made, or an address that names nothing: the list stands without it.
    if ((error as { status?: number }).status !== 404) throw error;
    into.receipts.set(key, null);
  }
}

/** Fetches into `into` what `want` needs. A failure of the statistics alone leaves the rest usable. */
export async function loadScreen(get: Get, into: Fetched, want: Wanted): Promise<{ statsFailed: boolean }> {
  const base: Promise<unknown>[] = [];
  if (!into.status) base.push(get("/v1/status").then((v) => (into.status = v)));
  if (!into.settings) base.push(get("/v1/settings").then((v) => (into.settings = v)));
  base.push(loadList(get, into, pageRows(want.n)));
  await Promise.all(base);

  if (want.view === "home") {
    // An address can name a receipt further down than what is loaded.
    if (want.open && into.list.rows.length < into.list.count && !into.list.rows.some((r: any) => keyOf(r) === want.open))
      await loadList(get, into, into.list.count);
    await loadReceipt(get, into, currentKey(want.open, want.narrow, into.list));
  }
  if (want.view === "stats" && into.list.count) {
    const kinds = new Set(["day", want.period, want.period === "year" ? "month" : "day"]);
    try {
      await Promise.all(
        [...kinds]
          .filter((kind) => !into.stats.has(kind))
          .map(async (kind) =>
            into.stats.set(kind, await get(`/v1/stats?${new URLSearchParams({ period: kind, tz: want.timeZone })}`)),
          ),
      );
    } catch (error) {
      if ((error as { status?: number }).status === 401) throw error;
      return { statsFailed: true };
    }
  }
  return { statsFailed: false };
}

/**
 * The title setting for one opening of the share window. It may have been changed elsewhere since the page read it,
 * so each opening reads it again; until then, and when it cannot be read, the title stays hidden.
 */
export function shareGate(read: () => Promise<{ hideOnShare?: unknown }>) {
  let turn = 0;
  let pending = false;
  /** `hide`: what the setting asks; `canShow`: it was read and says hide, so it may be overruled once. */
  let state: { hide: boolean; canShow: boolean } | null = null;
  return {
    get state() {
      return state;
    },
    async open(done: () => void) {
      if (state || pending) return;
      pending = true;
      const mine = ++turn;
      let next = { hide: true, canShow: false };
      try {
        const { hideOnShare } = await read();
        if (hideOnShare === false) next = { hide: false, canShow: false };
        else if (hideOnShare === true) next = { hide: true, canShow: true };
      } catch {
        // Unread: hidden.
      }
      if (mine !== turn) return;
      pending = false;
      state = next;
      done();
    },
    close() {
      turn++;
      pending = false;
      state = null;
    },
  };
}
