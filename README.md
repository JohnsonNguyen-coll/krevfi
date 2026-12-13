# Krevfi

Krevfi is a cross-venue funding arbitrage app with a landing page, public Funding Radar and a two-leg trading workflow under development.

## Run locally

Use Node.js 22.12 or later.

```sh
npm ci
npm run dev
npm test
npm run build
```

Open the Vite URL for the landing page or append `/app` for Funding Radar. The included Vite middleware provides the read-only funding API locally. Use `npm run preview` to inspect the production build locally.

Set `VITE_PRIVY_APP_ID` in `.env` to enable sign-in. Add the browser origin in the Privy dashboard. The app ID is public. Keep any Privy app secret and exchange credentials outside frontend environment variables.

## Deploy Vercel and Railway separately

Use the repository root for both projects. Use Node 22.12+ on Vercel.
Both services need the same public `VITE_PRIVY_APP_ID`. Keep database, Redis,
encryption and exchange credentials exclusively on Railway.

1. Assign the frontend domain in Vercel and add its exact HTTPS origin to Privy.
2. Connect Railway to the repository. It reads `railway.json` and builds
   `Dockerfile.backend`. Generate an HTTPS domain for the service. Use a single
   replica initially and a plan with enough usage for continuous operation.
   Serverless is disabled in config. Keep the Docker start command and the
   platform-provided PORT. The image checks the Lighter 1.3.2 native signer at
   build time. Leave the Python path at the image default.
3. Configure Railway using the Supabase steps below. Set `KREVFI_ALLOWED_ORIGINS`
   to the exact Vercel origin, e.g. `https://krevfi.example`. Separate multiple
   trusted origins with commas. Preview domains need individual approval.
   Use `KREVFI_DATABASE_CA_FILE=/app/certs/prod-ca-2021.crt` for the included
   Supabase CA. Preserve the original credential key. Set the network explicitly,
   start with `KREVFI_ENABLE_ORDERS=false` and add `DECIBEL_NODE_API_KEY` for
   Decibel. Redis is optional. Check `/healthz` for HTTP 200.
4. On Vercel set `VITE_API_URL` to the Railway HTTPS origin without a path,
   then deploy. The static build uses `vite.frontend.js` and `vercel.json`.
   Changes to either public Vite variable require a rebuild. Verify a direct
   reload of `/app/trade`, `/app/positions` and `/app/market-making`. Check
   the WebSocket upgrade to the Railway host on Current rates.
5. Before enabling execution, coordinate the old worker shutdown and inspect
   scheduled jobs and open positions. Enabling orders can resume existing bots.

For a local split, set `KREVFI_ALLOWED_ORIGINS=http://127.0.0.1:5173` and run
`npm run start:backend` with the database configured. Run `npm run dev` with
`VITE_API_URL=http://127.0.0.1:4173` to disable the embedded Vite backend.
Leave both variables blank for the original combined local workflow.

## Deploy with Supabase

1. Apply [the trading schema](supabase/migrations/001_trading.sql) and [the automation migration](supabase/migrations/002_automation.sql) and [Decibel funding history](supabase/migrations/003_decibel_funding.sql) to your Supabase project before starting the backend.
2. In Supabase Dashboard → Connect, copy a Direct connection URL or a Session pooler URL. Set it as `KREVFI_DATABASE_URL` in the production environment or `.env.production.local`. Provide `KREVFI_DATABASE_CA_FILE` if the PostgreSQL endpoint requires the project's CA certificate for TLS verification.
3. Preserve the existing Privy app ID and `KREVFI_CREDENTIAL_KEY`. For a fresh install, generate the credential key as shown below. For existing SQLite data, stop the old trading backend and run `npm run db:import -- path/to/trading.sqlite` once against the empty Supabase schema. This imports ciphertext, positions and pending Reya signers in one transaction. Request fresh quotes after the switch.
4. For a combined deployment, run `npm ci`, `npm run build`, then `npm start` on the backend host. Set `PORT` if your host requires a specific port. Forward HTTPS and WebSocket upgrades through the reverse proxy. `GET /healthz` checks database connectivity.
5. Verify connections and positions before routing trading traffic to the new backend. Use the same Privy app, database, network and encryption key on each replica.

Production uses a shared Postgres pool, single-use quotes and per-user session advisory locks. Use a persistent Node process and session-mode database connections for order execution. The build compresses static resources and the production server caches fingerprinted assets. SQLite remains available with `npm run dev` when no database URL is configured.

## Shared Funding Radar cache

Set `KREVFI_REDIS_URL` on the backend to the **Connect → TCP** URL from Upstash
(`rediss://default:<password>@<host>:<port>`). Use a separate database for development.
Keep this URL out of Vite client variables and source control. Restart the backend after changing it.
Leave it empty for local caching only. Plain Redis TCP is restricted to loopback.

The cache shares compressed public scan totals for up to 180 seconds and asset histories
for 30 seconds. Partial scans with usable data retry after 30 seconds. Decibel history
is cached separately so backfills can progress. Each process retains at most 128 entries
and 2 MiB of compressed payloads for these routes, plus temporary working memory.
Concurrent identical reads share one request per process. Redis failures fall back to
local reads and upstream sources. Watch command count and bandwidth in Upstash.
Only compressed values up to 16 KiB are written to Redis. A local token bucket
limits cache GET and SET commands to 8/minute on average with an initial burst of 32.
At most 357,152 such commands fit into 31 days per continuously running process.
Set `KREVFI_REDIS_COMMANDS_PER_MINUTE` to 8 divided by the number of backend
processes sharing the database (e.g. 4 for two). Each restart refills the burst.
Connection commands, other clients and retries also count toward provider limits.
When budget runs out, cache misses go directly to sources. A monthly request
limit error suppresses Redis reads and writes for an hour before another attempt.
Live feeds, execution books, account data and trading coordination never use this cache.

## Automatic funding arbitrage

Choose Automatic in Create Bot, select both venues, and review the hold time, reopen delay, and slippage before starting. The backend runs the selected pair while the service is online. It pauses on unresolved orders, changed venue accounts, or a reopen quote with a worse entry spread than initially approved. Stop bot in Positions cancels the schedule. Use Wind Down to close any position still open.

## Current coverage

- Funding Radar connects to Lighter, TradeXYZ on Hyperliquid, Ondo, RISEx, Arcus, QFEX and Bullet for native history. Radar ranks pairs with a complete selected window of up to 30 days. Asset listings vary by venue.
- The asset picker refreshes from venue perpetual-market catalogs, including Reya and TxFlow. Cross-venue rows use an exact underlying ticker match. Aliases, ambiguous duplicate listings and spot markets are excluded from the matching logic.
- For Reya, TxFlow and Decibel, set the optional server-side `LORIS_API_KEY` for access to the Loris settlement endpoint. Reya and TxFlow can also report current rates separately. Landing charts and tickers contain labeled illustrative values.
- Create Bot supports order entry on Lighter, TradeXYZ, Ondo, RISEx, Reya, Arcus, QFEX, TxFlow, Decibel and Bullet when the server and venue accounts are configured. It sizes both legs in the same underlying units and quotes using order-book depth. Positions supports reconciliation and an explicit reduce-only close quote. Available assets depend on both venues.
- The platform fee preview uses 3 bps on four assumed fills at the entered notional per leg. Collection and account-specific exchange fee estimates are pending.
- `frontend/` contains the React app and public brand assets. `backend/` contains the funding and trading APIs. Shared project commands and environment configuration live at the repository root.
- Logo source URLs are tracked in `frontend/src/brands.json`. Product UI rules are in `DESIGN.md`.

Commit completed changes with a Conventional Commit in English without a parenthesized scope.

## Local trading configuration

### Decibel mainnet

Create a Geomi API key for Krevfi's backend and put it in `.env` as `DECIBEL_NODE_API_KEY`. Restart the server after saving. Krevfi uses this key for Decibel REST and Aptos fullnode requests. [Decibel setup guide](https://docs.decibel.trade/quickstart/node-api-key) · [Geomi API keys](https://geomi.dev/docs/api-keys)

In Create Bot, each user connects a Decibel subaccount and a dedicated API wallet authorized to trade perps on that subaccount. That wallet needs APT for transaction fees. [Decibel API wallet settings](https://app.decibel.trade/api)

### Shared settings

Use the values in `.env.example` as a starting point for `.env`. Configure `VITE_PRIVY_APP_ID` and set a server-only `KREVFI_CREDENTIAL_KEY` to the output of `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. The local SQLite store under `work/` encrypts account credentials with this key. Keep the key across restarts and run one server process for this database.

Mainnet is the default endpoint for quotes and account connections. Set `KREVFI_ENABLE_ORDERS=true` to enable order submission on the selected network. A real account connection requires the Privy app ID and an authorized venue account. Set `KREVFI_TRADE_NETWORK=testnet` when using test-network accounts. Market quotes and venue states can change independently. Refresh both legs from Positions after submission, especially if the request outcome is unknown.
