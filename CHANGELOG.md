# Changelog

## 0.9.0

- `open` shows the saved receipts in the browser (macOS and Linux): a list, one receipt, statistics by day, week, month
  and year, settings, and sharing as an image or text.
- `share` prints one receipt as text to paste, with the title hidden unless the setting says otherwise.
- New wording in the terminal, for example "First message", "Re-reading earlier text" and "Estimated total (USD)".
- A total that is only a minimum shows no shares.
- `GET /v1/receipt` gives the worked out receipt.

To update: `git pull`, `npm install && npm run build`, then `kvitto install` again. Saved receipts and backups are kept.

## 0.8.0

First public release.

- Receipts for Claude Code sessions in the terminal: `show`, `list`, `stats`.
- Local storage in a Docker app, with `scan`, `backup` and `restore`.
- Optional automatic saving through Claude Code hooks (macOS and Linux).
