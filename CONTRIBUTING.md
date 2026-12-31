# Contributing

## Setup

Node.js 22.16 or later runs all the tests directly. On an older Node 22, the app's tests run in Docker.

```sh
npm install
npm test
npm run typecheck
```

Changes to the app, the client's Docker calls or the hook also need `npm run test:docker`.

## Rules

- **Tests use made-up logs only.** `test/helpers.ts` has the builders.
- **Never paste real session logs** into an issue, a pull request or a test. They hold your messages, file paths and
  code. The same goes for backups, receipt titles and the key file.
- No runtime dependencies.
- A new tool is an adapter in `src/providers/` that implements `ProviderAdapter` (`src/types.ts`): list sessions, read
  one, and stat their files. Splitting, pricing, storage and printing are shared.
- If the collector reads or computes something differently, raise `COLLECTOR_VERSION` in `src/version.ts`.

Please open an issue before a large change. There is no guarantee of a reply or a merge.
