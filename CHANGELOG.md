# Changelog

## 0.9.0

- `open` shows the saved receipts in the browser (macOS and Linux). The page has a list, statistics and settings, and
  shares a receipt as a PNG image or as text.
- `share` prints one receipt as text to paste, with the title hidden unless you turn that off in the page's
  settings.
- New wording in the terminal, for example "First message", "Re-reading earlier text" and "Estimated total (USD)".
- When the total is only a minimum ("at least"), the receipt shows no percentages.
- The app's `GET /v1/receipt` returns one calculated receipt.

To update: `git pull`, `npm install && npm run build`, then `kvitto install` again. Saved receipts and backups are kept.

## 0.8.0

First public release.

- Receipts for Claude Code sessions in the terminal: `show`, `list`, `stats`.
- Local storage in a Docker app, with `scan`, `backup` and `restore`.
- Optional automatic saving through Claude Code hooks (macOS and Linux).
