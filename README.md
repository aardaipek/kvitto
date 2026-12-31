<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme-header-dark.svg">
    <img src="assets/readme-header-light.svg" alt="kvitto" width="100%">
  </picture>
</p>

A cost receipt for each Claude Code session, made on your computer. *Kvitto* is Swedish for "receipt".

[![CI](https://github.com/aardaipek/kvitto/actions/workflows/ci.yml/badge.svg)](https://github.com/aardaipek/kvitto/actions/workflows/ci.yml)

[Quick start](#quick-start) · [Privacy](#privacy) · [Uninstall](#uninstall) · [Limits](#known-limits)

```text
$ kvitto show
Add CSV export to the report page · in progress
Estimated total (USD) ≈ $0.76 · 400,820 tokens

Where did the tokens go?   Cost  Share
First message             $0.49    65%
2 later messages          $0.21    27%
Re-reading earlier text   $0.06     8%

Claude Opus 5.6 · 3 messages
Working time: 6 min
This estimate uses the session log and standard API prices.
Your actual charges may differ. Your subscription may cover this usage.
```

Example output of `kvitto show` after install, from made-up data.

## Quick start

You need Node.js 22 or later, git and at least one Claude Code session on this computer. This prints the receipt of your
most recent Claude Code session:

```sh
git clone https://github.com/aardaipek/kvitto && cd kvitto
npm install && npm run build
node dist/src/cli.js show
```

Docker is not needed for this. Before `install`, no setting is changed and nothing is stored. The last line says
`The app is not installed: this receipt was not saved`, which is expected here.

## What works today

- Claude Code sessions
- A receipt in the terminal
- Saved receipts in a local Docker app, with `list`, `stats`, `backup` and `restore`
- One receipt as text to paste, with `share`
- A page in your browser, with `open`. It lists the saved receipts, shows statistics and settings, and can share a
  receipt as a PNG image or as text.
- Optional automatic saving through Claude Code hooks (macOS and Linux). It is new and little tested.

Not yet: Codex, Antigravity, an npm package, a prebuilt Docker image, and automatic saving and `open` on Windows.

## Privacy

**A saved title can quote a session's first message.** A session without a title of its own gets the first
60 characters of its first message, written by you or by an agent. A title can hold private text or a file path. It is
kept in the database and in backups.

**Read:** the `.jsonl` session logs under `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`), of all your projects.

**Written, only after `install`:**

- `~/.kvitto/`: port, key, a copy of the settings and the Compose file
- A database in a Docker volume
- Only if you answer `y`: three hook entries in Claude Code's `settings.json`, with a hook record and a backup of that
  file in `~/.kvitto/`

**Stored in the database:** token counts, costs, model names, times, session and model call ids, titles and state
flags. For each log file read: its size, its modification time and digests of its relative path and content. No raw log,
and no message text or plain file path beyond what a title quotes.

**In the browser:** `kvitto open` gives the browser a code that works once, within 60 seconds, and the browser gets a
cookie for 12 hours. With that cookie, the page can read the saved receipts and change the settings. It cannot add, back up or
restore data, and it never gets the key. Browsers do not keep cookies apart by port, so another server on `127.0.0.1`
that your browser visits can see the cookie, and could use it to read your receipts and change the settings. The
address with the code is passed to the program that opens the browser, so other users of this computer may be able to
see it for a moment.

**Shared receipts:** the text from `kvitto share`, and the text and image from the page, leave out the session title
unless you choose to show it. The title also stays hidden when the app cannot give the current setting. They hold no
session id and no time of day.

**Not sent:** kvitto sends no data to the internet, has no telemetry, calls no model and spends no tokens. Installing
downloads the build tools from npm and the Node base image from Docker Hub.

**Not protected:** the database is not encrypted. Another program running under your account can read the key, and it
can read the logs too. Docker does not stop the container from making connections; that it makes none is a property of
the code.

## Save your receipts

This needs Docker: Docker Desktop, or Docker Engine 28 or later on Linux. The `docker` program does not have to be on
your `PATH`; `KVITTO_DOCKER` can name it.

From the `kvitto` folder:

```sh
npm link          # gives you the `kvitto` command
kvitto install    # builds the image and starts the container
kvitto scan       # saves the sessions you already have
kvitto open       # shows them in your browser (macOS and Linux)
```

Without `npm link`, write `node dist/src/cli.js` instead of `kvitto`.

`install` creates `~/.kvitto`, a container, and the volume `kvitto-data`. The app listens on `127.0.0.1:47811` only
(`kvitto install --port N` to change the port). Then it shows the hook entries and asks `[y/N]` before writing them.
With them, receipts are saved after replies (Claude Code 2.1.335 or later). Without them, run `kvitto scan` to save.

To update: `git pull`, `npm install && npm run build`, then `kvitto install` again.

## Uninstall

If you may want the saved receipts later, back them up first, while the app is still installed. Claude Code deletes its
logs after 30 days by default, and then the database is the only copy.

```sh
kvitto backup ~/kvitto-backup.db
```

Use a new file name, outside the kvitto data folder (`~/.kvitto`, or your `KVITTO_HOME`). Go on only when you see
`Backup written to` and no warning after it.

Then remove the hook entries, the container and the command:

```sh
kvitto uninstall
npm unlink -g kvitto
```

If `uninstall` cannot edit the settings file, it prints how to remove the entries by hand. Your receipts stay in the
Docker volume, so `install` brings them back.

To delete the saved receipts as well, run the commands below. This cannot be undone. Run them only after `kvitto
uninstall` succeeded and any hook entries it asked you to remove by hand are gone. The commands apply only to the
default installation. If you set `KVITTO_HOME`, follow the instructions in [The app](docs/how-it-works.md#the-app) for
that installation.

```sh
docker volume rm kvitto-data
docker image rm kvitto:local
rm -rf ~/.kvitto
```

## Commands

| Command | What it does |
| --- | --- |
| `show [session]` | Receipt of one session, by id or id prefix (default: the most recent); saves it if the app is running |
| `scan` | Reads the logs and saves what is new or changed |
| `share [session]` | One receipt as text to paste; the title is hidden unless you change this in the page's settings |
| `open` | Collects new and changed sessions, then opens your saved receipts in the browser (macOS and Linux) |
| `list [--all]` | Saved receipts, newest first |
| `stats [day\|week\|month\|year] [--all]` | Totals per period, model, app and line |
| `config [set idle-hours <value>]` | Hours of silence after which a session counts as finished (1 to 720, default 24) |
| `backup <file>` / `restore <file>` | Copies the database to a file, or replaces it with one |
| `install [--port N]` / `uninstall` | Sets up or removes the app and the hook entries |
| `doctor` | Checks Docker, the app, the hook entries and the logs |

`--idle-hours N` changes the idle time for one `show`, `share` or `list`. If Docker is not running, `show` and `share`
still print the receipt from the log and say it was not saved. `open` uses the program in `KVITTO_BROWSER`, when set, to
open the address.

## How the numbers are computed

- **First message** is the new input, cache writes, output and web search fees for your first message.
- **Later messages** is the same for every message after it.
- **Re-reading earlier text** is what was read from the cache.

The receipt says how it got the total: Claude Code's own cost estimate, that estimate plus later usage, or the sum from
the log. Costs calculated from the log use standard API prices. Your actual charges may differ. When a cost cannot be
read, the receipt says `Could not read` instead of zero. When part of a log cannot be read, the total says `at least`
and no shares are shown, unless the total is Claude Code's own estimate. [Details](docs/how-it-works.md).

## Known limits

- The total can be lower than Claude Code's own cost estimate. The cause is not proven. When Claude Code has no current
  estimate for a session, the total is the sum from the log and can be low.
- Claude Code deletes old logs (30 days by default). A session deleted before it was saved has no receipt.
- The log format is not a documented interface and changes between versions.
- A call copied into a forked session is recognised only when the log records where it came from.
- Notices that another app sends as ordinary text can be counted as your message. This moves cost between the first and
  later lines; the total does not change.
- Prices do not include batch discounts, negotiated discounts or taxes.
- The whole tool has been tried on macOS only, and the page only in Chrome.

## Contributing

```sh
npm test             # build and run the tests, with made-up logs only
npm run typecheck
npm run test:docker  # against a real container with its own folder and volume, removed afterwards
```

A new tool is added as an adapter in `src/providers/`. See [CONTRIBUTING.md](CONTRIBUTING.md). Report security
problems as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The font in `web/fonts/` is Recursive, under the
[SIL Open Font License](web/fonts/Recursive-OFL.txt).
