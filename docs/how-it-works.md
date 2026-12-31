# How it works

The details behind a receipt. For installing and daily use, see the [README](../README.md).

## How the numbers are computed

**Source.** `projects/<project>/<session>.jsonl` and the session's `subagents/` files.

**Model calls.** One call is written on several lines. Lines are merged by `message.id`, taking the largest value of each
field. A call that a forked or resumed session copied from an earlier one is counted once, in the earlier session, with
the fullest counts any saved copy holds. Only sessions linked this way (a session, what it was derived from, and what
else was derived from the same source) are compared. Every saved receipt keeps all its calls, and which one counts a
call is decided when it is read: the order of saving does not matter, and if the earlier receipt later no longer holds
the call, it counts in the later one again. `show` also saves the sessions the shown one was derived from. Without the
app, a call the earlier session's log holds is counted there. While the earlier session cannot be read in full and is
not saved, the receipt says the copied calls may be counted again.

**Three lines.** Every token is in exactly one of them, so they add up to the total.

| Line | What is in it |
| --- | --- |
| First message | New input, cache writes, output and web search fees of the calls for message 1 |
| N later messages | The same, for every later message |
| Re-reading earlier text | Cache reads of all calls: instructions, tool definitions and earlier messages |

**Messages.** A message is something you sent that received at least one model call. Task notifications, messages from
other agents, hook text and command output are not messages. The prompt that opens a session counts as message 1 even
when an agent wrote it. Calls of a subagent belong to the message during which it started. A prompt you queued while
the agent was working is a message too, even when its text repeats an earlier one.

**Cost.** Standard API price per call, from the table in `src/pricing.ts`, checked on 2026-12-30 against
[Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing). It covers 5 minute and 1 hour
cache writes, the long prompt tier of Haiku 5.5, fast mode, US-only inference and web search fees recorded in the log.
Model ids must match exactly; only a release date suffix is ignored. Your subscription may cover this usage.

**The total.** When Claude Code wrote its own cost figure for the session and nothing was used afterwards, and it is not
lower than the sum from the log (with a call that has no price or counts: than what the other calls cost), that figure
is the total. What the log does not detail has its own line, so the lines
still add up. A lower figure is shown beside the total from the log. The receipt says whose figure the total is. A call
keeps the price it was saved with; a newer price table does not reprice deleted logs.

**When the session went on after the figure.** What the figure had beyond the calls it covered is kept, and the calls
made after it are added at list price, so the total does not fall when a session continues. The receipt says the figure
itself is not current. This is done only when the calls before and after the figure can be told apart: not with a subagent
call without a time, a later line that changes a covered call, an unreadable or missing subagent log, copied calls, or a
figure not above the covered calls. Then the total is the sum from the log.

A damaged line in the main log after the figure does not undo it: what the figure says was already spent, so the total
stays "figure plus later calls" and the receipt says a line could not be read; only usage on that line is missing. The
exception that could count a call twice needs the damaged line to be the only trace, before the figure, of a call that
continues after it; that call's cost would then be counted in both. A damaged line in a subagent log, whose place cannot
be told, falls back to the sum from the log. In a forked session with copied calls, Claude
Code's figure is not used at all, because it counts them.

**Working time.** The time that led to a reply or a tool result, over the session and its subagents, counted once when
they overlap. Compacting the conversation counts, by the length the log states. Time before a message and time waiting
for your answer to a question do not count, unless something else was running meanwhile. If the log is silent for
more than 10 minutes inside counted time, it cannot tell a permission prompt from a long command, and the time says
"Could not read". A shorter wait at a permission prompt is counted.

**Per model.** One row per model when more than one was used. In statistics, the amount the log does not detail has its
own row; it is not spread over models.

**Unreadable is not zero.** If a model has no price, or a call has no token counts, the receipt says "Could not read".
So do statistics when no cost is known; "at least" means some of it is known. A session with a known total and a call
without a price can span several days, weeks or months: each of those periods is then "at least", and what the total has
beyond the priced calls is on its own row, "Included in the total without a daily breakdown" (weekly, monthly or yearly
in those tables). When only some of its periods are shown, the
grand total is "at least" too.
A session that was not read whole (a damaged line or file, or a limit) has a total that is "at least", unless it is
Claude Code's own figure. Statistics mark its periods and its app the same way, but not the model and line rows,
because nothing says where the missing part belongs. Such a receipt shows no shares, and when its known part rounds to
$0.00 it says "Could not read".
Cache writes count as read only when the log gives their total, or both the 5 minute and the 1 hour figure.
Lines that cannot be parsed are reported.

**State.** *in progress* until the session has been idle for 24 hours (`idle-hours`). After that *completed* if the last request got its
full answer, otherwise *interrupted* (cancelled, API error, stopped at a tool call, or no answer). *Completed* does not
say the work is good.

**When part of a log is lost.** If a log gets a damaged line or loses a file (for example its subagent logs) and the
session goes on, what was saved is kept and new usage is added: no call is dropped and a call takes its higher count.
The receipt says it may be incomplete. In such a receipt, working time says "Could not read" when something could only
be taken from the saved copy, and Claude Code's figure is used only if it cannot be older than any call in it. A reading
that has everything replaces the saved one. A reading that arrives late (it started before the saved one, or an older
collector made it) only adds: it never lowers a count.

**When the collector changes.** A newer version of this app may count better, so its reading may lower saved counts. It
does so only with a complete reading that started after the saved one and covers every file it used, and only after the
database has been copied: once per newer version, before its first write, to
`backups/before-collector-<version>-<time>.db` in the data volume. A receipt that holds anything from an older collector
or price table stays marked with it, and the next `scan` reads its session again, changed or not. A newer price table
alone never lowers token counts.

**Title.** Your title for the session, else the one Claude Code generated, else the first 60 characters of the first
prompt, also when an agent wrote it. A title can hold private text or a file path.

## Automatic saving

`install` can add three hook entries to Claude Code's settings file, `~/.claude/settings.json` (or
`$CLAUDE_CONFIG_DIR/settings.json`): for `Stop` (Claude finished a reply), `Interrupt` (a turn was interrupted) and
`StopFailure` (a turn ended with an API error). When the entries have to be added or updated, it shows them and writes
only if you answer `y`; when they are already right, it asks nothing. Claude Code 2.1.335 or later is needed (an older
one may warn about `Interrupt` in every session).

- The entries start a collector in the background. It asks nothing, calls no model, spends no tokens and cannot stop or
  continue the agent; a closed Docker or a deleted tool shows nothing in the session.
- The collector reads the local session logs of all your projects and saves what is new or changed to the local Docker
  database. It takes nothing from the hook input.
- Without the hook entries, run `scan` yourself.
- When Docker is running again, the next background collection can save receipts from logs still on disk. Run `scan`
  to collect them and wait for the result. `show`, `share`, `list` and `stats` also start the collector, so their own
  output may not have them yet.
- A resumed session is *in progress* again and its new calls are added.
- Your other hooks and settings stay. A backup is kept in `~/.kvitto/settings-before-hook.json`
  (`$KVITTO_HOME` if set). `install` does not touch a settings file that is read only, cannot be read as JSON, or is
  a link without a target: it prints how to add the entries by hand.
- If the settings file still matches what `install` wrote and the original can be restored, `uninstall` restores it byte
  for byte or deletes it if `install` created it. In other cases, `uninstall` tries to remove only this tool's hook
  entries, which may change the file layout. If it cannot edit the file, it prints manual instructions.
- The entries are kept in one settings file. To move them to another `CLAUDE_CONFIG_DIR`, run `uninstall` first.
- With your own `$CLAUDE_CONFIG_DIR` or `$KVITTO_HOME`, set it the same way for every `kvitto` command.
- On Windows no hook is added.

## The app

`install` puts a folder at `~/.kvitto` with the port, a random key, a copy of the settings and the Compose file.
`KVITTO_HOME` names another folder, which also gets its own container and volume. The app listens on
`127.0.0.1:47811` (`install --port N` to change it). The container is restarted with Docker; whether Docker starts when
you log in is your setting.

The app receives numbers, model names, times, session and model call ids, a title and the state flags. For every log
file read it also receives the size, the modification time and digests of the relative path and the content. It does not
receive the raw log, and no message text or plain file path beyond what a title quotes. The container runs as a normal user, with a read only file system,
no extra privileges and only the data volume. No log folder is mounted into it. It is reachable from this computer only.
Saved data needs the key or a browser session (see [The browser](#the-browser)).

`backup <file>` writes a consistent copy of the database. `restore <file>` replaces everything with it, and accepts only
a backup made by this app with the same schema that passes an integrity check. It takes a file of 350 MiB at most, and
`backup` warns when the file it wrote is larger. Each `restore` first copies the data as it was to
`backups/before-restore.db` in the volume, over the copy of the restore before.

With `KVITTO_HOME`, `config.json` in that folder names the project. The volume is `<project>-data`, the image
`<project>:local`, and the folder to remove is `KVITTO_HOME`. Run `kvitto uninstall` with the same `KVITTO_HOME` first.

## The browser

`open` collects new and changed sessions, asks the app for a code with the key, and gives the default browser the
address `http://127.0.0.1:<port>/open?code=…`. The app accepts the code once, within 60 seconds, answers with a session cookie
(`HttpOnly`, `SameSite=Strict`, 12 hours) and redirects to `/`, so the code does not stay in the address bar. Codes and
sessions are kept in memory, as hashes: they are not in the database or in backups, and restarting the app ends every
browser session. Run `open` again then.

- Only the app's own address is accepted as `Host`, and as `Origin` when there is one. No CORS permission is given.
- The page's own files hold no data and need no cookie.
- With the cookie, a page can read the status, the list, one receipt, statistics and settings, and change the settings.
  A read without an `Origin` needs `Sec-Fetch-Site: same-origin`, which browsers send. A write needs the `Origin`.
- Adding data, `backup` and `restore` need the key, which the browser never gets.
- `Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'`.

The page uses the same file as `share`, `src/share.ts`, for its copied text and image.

## Adding a provider

An adapter in `src/providers/` implements `ProviderAdapter` (`src/types.ts`): list sessions, read one, and stat their
files. Splitting, pricing, storage and printing are shared.
