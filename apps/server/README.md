# Peculiar Sheets, self-hosted on Cloudflare

A spreadsheet people edit together, running on Workers, Durable Objects and R2. No containers.

- **Worker** (`src/index.ts`): routes `/api`; everything else is the static web app from `apps/web`.
- **Directory** (`src/directory.ts`): one Durable Object with accounts, sessions, sharing and the document list.
- **Room** (`src/room.ts`): one Durable Object per spreadsheet. Orders edits and keeps every commit in SQLite.
- **Scripts** (`src/scripts.ts`): each run gets a copy of the spreadsheet in a Dynamic Worker of its own,
  without network or storage, and hands back one edit. So however heavy, it doesn't slow down editing.
- **R2**: the latest snapshot of each spreadsheet, so opening one does not replay its history, and an
  older one for every 500 or so edits, so that earlier versions are quick to put together.

Formulas are calculated in the browser. The server applies edits without recalculating. `.xlsx` and
`.csv` files are converted in the browser too.

## Good to know

- Sorting, filters, charts, comments, hidden rows and columns, and the spreadsheet's settings are shared:
  everyone with the spreadsheet open sees the same.
- `.xlsx` files carry cells, formatting, names, links, conditional formatting, and hidden rows and columns,
  but not filters, charts or comments, in either direction. Importing one says what was left out, such as
  dropdowns or images. Hidden sheets become visible, because there is no way to show them later, and so do
  hidden rows if the file has a filter.
- The locale in a spreadsheet's settings decides how numbers and dates are read and shown. Changing it
  changes no cell: a text such as `31/1/2026` stays a text until it is typed again.
- `TODAY()` and `NOW()` follow the time zone in the spreadsheet's settings. Without one they follow whoever
  is looking, so two people can see different days.
- Copying a spreadsheet copies its filters and charts. Comments stay behind.
- Scripts are kept with the spreadsheet, and only people who may edit it can see or run them. Undo and
  earlier versions leave them alone, `.xlsx` files don't carry them, and copies do if the person copying
  may edit the original. A run is stopped after 30 seconds of computing.
- Every edit is kept for good, and anyone who may edit can look at earlier versions and restore them.
  To get rid of something that must not be found in the history, copy the spreadsheet and delete the
  original from the trash.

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
pnpm --filter @peculiarnewbie/server test       # Worker on the local Workers runtime, ~1 min
pnpm --filter @peculiarnewbie/web test:e2e      # real Chromium; set CHROMIUM to its path if needed
```

## Deploy

You need a Cloudflare account on the Workers Paid plan ($5 a month, see below). From `apps/server`:

```sh
pnpm exec cf auth login
echo "SETUP_CODE=choose something long" > .prod.vars
pnpm run deploy --secrets-file .prod.vars
```

This creates the Worker, its Durable Objects and the R2 bucket, and prints the address. Open it and
create the first account with your setup code; that account can invite others. Do this right away,
and choose a code nobody can guess: it is all that protects a server without accounts. For later
versions, `pnpm run deploy` is enough.

`cloudflare.config.ts` describes the deployment. Set `SIGNUPS` to `"open"` there to let anyone
create an account. With several Cloudflare accounts, set `CLOUDFLARE_ACCOUNT_ID` or use a
[profile](https://developers.cloudflare.com/cf/) to choose one.

### Which plan

It runs on Workers Paid. A Room goes to sleep about 10 seconds after the last edit or cursor
movement, even while people keep the spreadsheet open, and is not billed for that time.

The Free plan is untested. It allows 10 ms of CPU time per request, and Cloudflare's documentation
does not say clearly whether that applies to Durable Objects. Signing in needs about 160 ms (hashing
passwords is slow on purpose), creating a spreadsheet about 40 ms, and the first edit after a Room
wakes up as much as 20 ms.
