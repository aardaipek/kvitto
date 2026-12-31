/**
 * How long the agent worked: the union of the time that led up to a reply or a tool result, over the session log and
 * its subagents, plus compactions, which state their own length. Time before a prompt is the person's, and so is a
 * tool that asks them something. While a turn is open, notes the program writes (attachments, system records) do not
 * cut the time they fall in. Turn duration records are not used: nearly no session has them.
 */

type Json = Record<string, any>;

/**
 * A longer silence inside counted time could be a permission prompt left unanswered or a tool that really ran that
 * long; the log does not say which, so the duration is unknown. It is the longest a shell command may run by default.
 */
export const SILENCE_LIMIT_MS = 10 * 60_000;

const ASKS_THE_PERSON = /^(AskUserQuestion|ExitPlanMode)$|request_access$/;

const isToolResult = (record: Json) =>
  "toolUseResult" in record ||
  (Array.isArray(record.message?.content) && record.message.content.every((p: Json) => p?.type === "tool_result"));

function counted(records: Json[], into: [number, number][], seen: number[]) {
  const tools = new Map<unknown, string>();
  /** Called and not answered yet: when, and whether it ran beside a question to the person. */
  const pending = new Map<unknown, { at: number; asks: boolean; beside: boolean }>();
  let previous: number | null = null;
  /** The agent has something to do: a prompt or a tool result, or a reply that only thought or called a tool. */
  let open = false;
  /** A tool was called and has not answered: it may be silent for any length of time. */
  let running = false;
  for (const record of records) {
    const content = record.message?.content;
    if (record.type === "assistant" && Array.isArray(content))
      for (const part of content) if (part?.type === "tool_use") tools.set(part.id, String(part.name));
    if (!["assistant", "user", "system", "attachment"].includes(record.type)) continue;
    const at = Date.parse(record.timestamp);
    if (Number.isNaN(at)) continue;
    const note = record.type === "system" || record.type === "attachment";
    // Within an open turn a note does not move the start of the next counted stretch. With no tool running, one
    // that follows a long silence is where the agent started again.
    const passing = note && open && previous !== null && (running || at - previous <= SILENCE_LIMIT_MS);
    const reply = record.type === "assistant" && !record.isApiErrorMessage && record.message?.model !== "<synthetic>";
    const result = record.type === "user" && isToolResult(record);
    if (reply || record.type === "user") seen.push(at);
    const waited =
      result &&
      ((typeof record.toolUseResult === "string" && record.toolUseResult.includes("rejected")) ||
        (Array.isArray(content) && content.some((p) => ASKS_THE_PERSON.test(tools.get(p?.tool_use_id) ?? ""))));
    if ((reply || result) && !waited && previous !== null && at > previous) into.push([previous, at]);
    for (const part of Array.isArray(content) ? content : []) {
      if (reply && part?.type === "tool_use") {
        const asks = ASKS_THE_PERSON.test(String(part.name));
        const others = [...pending.values()];
        if (asks) for (const other of others) other.beside = true;
        pending.set(part.id, { at, asks, beside: others.some((other) => other.asks) });
      } else if (part?.type === "tool_result") {
        const call = pending.get(part.tool_use_id);
        pending.delete(part.tool_use_id);
        const rejected = typeof record.toolUseResult === "string" && record.toolUseResult.includes("rejected");
        // Waiting for the person is left out only while nothing else runs.
        if (call && !call.asks && call.beside && !rejected && at > call.at) into.push([call.at, at]);
      }
    }
    const compacted = record.subtype === "compact_boundary" ? record.compactMetadata?.durationMs : undefined;
    if (typeof compacted === "number" && compacted > 0 && Number.isFinite(compacted)) {
      into.push([at - compacted, at]);
      seen.push(at - compacted, at);
    }

    if (record.type === "assistant") {
      const parts: Json[] = Array.isArray(content) ? content : [];
      running = reply && (running || parts.some((p) => p?.type === "tool_use"));
      // A reply with text and no tool call is where a turn ends, whether or not the log says so.
      open = reply && (running || !parts.some((p) => p?.type === "text"));
    } else if (record.type === "user") {
      const text = String(typeof content === "string" ? content : (content?.[0]?.text ?? ""));
      running = false;
      if (text.startsWith("[Request interrupted")) open = false;
      else if (!record.isMeta && !text.startsWith("<local-command")) open = true;
    } else if (record.attachment?.type === "queued_command") open = true;

    if (passing) {
      // What the program writes on its own shows it was not silent; a queued message is the person's.
      if (record.attachment?.type !== "queued_command") seen.push(at);
      continue;
    }
    previous = previous === null ? at : Math.max(previous, at);
  }
}

/** null: the logs do not allow it to be worked out. */
export function workedMs(logs: Json[][]): number | null {
  const intervals: [number, number][] = [];
  const seen: number[] = [];
  for (const records of logs) counted(records, intervals, seen);
  if (!intervals.length) return null;
  seen.sort((a, b) => a - b);
  // The first index in `seen` after `at`.
  const after = (at: number) => {
    let low = 0;
    let high = seen.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (seen[middle]! <= at) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of intervals) {
    if (to - from > SILENCE_LIMIT_MS) {
      // Another log may show the agent busy in between.
      let last = from;
      for (let i = after(from); i < seen.length && seen[i]! < to; i++) {
        if (seen[i]! - last > SILENCE_LIMIT_MS) return null;
        last = seen[i]!;
      }
      if (to - last > SILENCE_LIMIT_MS) return null;
    }
    if (to > end) total += to - Math.max(from, end);
    end = Math.max(end, to);
  }
  return total;
}
