# Peculiar Sheets, self-hosted on Cloudflare

A spreadsheet people edit together, running on Workers, Durable Objects and R2. No containers.

- **Worker** (`src/index.ts`): routes `/api`; everything else is the static web app from `apps/web`.
- **Directory** (`src/directory.ts`): one Durable Object with accounts, sessions, sharing and the document list.
- **Room** (`src/room.ts`): one Durable Object per spreadsheet. Orders edits and keeps every commit in SQLite.
- **R2**: a snapshot per spreadsheet, so opening one does not replay its history.

Formulas are calculated in the browser. The server applies edits without recalculating. `.xlsx` and
`.csv` files are converted in the browser too.

## Run locally

```sh
pnpm install
cp apps/server/.dev.vars.example apps/server/.dev.vars
pnpm --filter @peculiarnewbie/web build
pnpm --filter @peculiarnewbie/server dev     # http://localhost:8787
```

The first account needs the setup code from `.dev.vars`. For hot reload, also run
`pnpm --filter @peculiarnewbie/web dev` and open http://localhost:5173.

## Test

```sh
pnpm --filter @peculiarnewbie/server test       # Worker on the local Workers runtime, ~45 s
pnpm --filter @peculiarnewbie/web test:e2e      # real Chromium; set CHROMIUM to its path if needed
```

## Deploy

Not tried on a real Cloudflare account yet. The intended steps, from `apps/server`:

```sh
npx wrangler login
npx wrangler r2 bucket create peculiar-sheets
npx wrangler secret put SETUP_CODE              # choose something long; the first account needs it
pnpm run deploy
```

Set `SIGNUPS` to `"open"` in `wrangler.jsonc` to let anyone create an account.
