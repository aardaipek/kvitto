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
TOTAL ≈ $0.76 · 400,820 tokens

Where did the tokens go?           Cost  Share
First request                     $0.49    65%
2 later messages                  $0.21    27%
Re-reading what was already sent  $0.06     8%

Claude Opus 5.6 · 3 messages
Working time: 6 min
The total is calculated from the session log.
Calculated at API list prices; a subscription may not charge this separately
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

Today:

- Claude Code sessions
- A receipt in the terminal
- Saved receipts in a local Docker app, with `list`, `stats`, `backup` and `restore`
- Optional automatic saving through Claude Code hooks (macOS and Linux). It is new and little tested.

Not yet: Codex, Antigravity, a browser dashboard, sharing, an npm package, a prebuilt Docker image, and automatic saving
on Windows.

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
| `list [--all]` | Saved receipts, newest first |
| `stats [day\|week\|month\|year] [--all]` | Totals per period, model, app and line |
| `config [set idle-hours <value>]` | Hours of silence after which a session counts as finished (1 to 720, default 24) |
| `backup <file>` / `restore <file>` | Copies the database to a file, or replaces it with one |
| `install [--port N]` / `uninstall` | Sets up or removes the app and the hook entries |
| `doctor` | Checks Docker, the app, the hook entries and the logs |

`--idle-hours N` changes the idle time for one `show` or `list`. If Docker is not running, `show` still prints the
receipt from the log and says it was not saved.

## How the numbers are computed

- **First request** is the new input, cache writes, output and web search fees for your first message.
- **Later messages** is the same for every message after it.
- **Re-reading what was already sent** is what was read from the cache.

The receipt says how it got the total: Claude Code's own cost figure, that figure plus later usage, or the sum from the
log. Costs calculated from the log use API list prices. A subscription may not charge this amount separately. When a
cost cannot be read, the receipt says `Could not read` instead of zero. [Details](docs/how-it-works.md).

## Known limits

- The total can be lower than Claude Code's own cost figure. The cause is not proven. When Claude Code has no current
  figure for a session, the total is the sum from the log and can be low.
- Claude Code deletes old logs (30 days by default). A session deleted before it was saved has no receipt.
- The log format is not a documented interface and changes between versions.
- A call copied into a forked session is recognised only when the log records where it came from.
- Notices that another app sends as ordinary text can be counted as your message. This moves cost between the first and
  later lines; the total does not change.
- Prices do not include batch discounts, negotiated discounts or taxes.
- The whole tool has been tried on macOS only.

## Contributing

```sh
npm test             # build and run the tests, with made-up logs only
npm run typecheck
npm run test:docker  # against a real container with its own folder and volume, removed afterwards
```

A new tool is added as an adapter in `src/providers/`. See [CONTRIBUTING.md](CONTRIBUTING.md). Report security
problems as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
