# Krevfi

Krevfi is a cross-venue funding arbitrage app. This first milestone contains the local landing page, public Funding Radar, and the two-leg size and platform-fee preview.

## Run locally

Use Node.js 22.12 or later.

```sh
npm ci
npm run dev
npm test
npm run build
```

Open the Vite URL for the landing page or append `/app` for Funding Radar. The included Vite middleware provides the read-only funding API locally. Use `npm run preview` to preview the production build with the same middleware.

Set `VITE_PRIVY_APP_ID` in `.env.local` to enable sign-in. Add the browser origin in the Privy dashboard. The app ID is public. Keep any Privy app secret and exchange credentials outside frontend environment variables.

## Current coverage

- Funding Radar connects to Lighter, TradeXYZ on Hyperliquid, Ondo, RISEx, Arcus, QFEX and Bullet for native history. Radar ranks pairs with a complete selected window of up to 30 days. Asset listings vary by venue.
- For Reya, TxFlow and Decibel, set the optional server-side `LORIS_API_KEY` for access to the Loris settlement endpoint. Reya and TxFlow can also report current rates separately. Landing charts and tickers contain labeled illustrative values.
- The fee preview uses 3 bps on four assumed fills at the entered notional per leg. Exchange fees, depth-based execution costs, credentials, live execution, and live positions are pending.
- `frontend/` contains the React app and public brand assets. `backend/` contains the funding API. Shared project commands and environment configuration live at the repository root.
- Logo source URLs are tracked in `frontend/src/brands.json`. Product UI rules are in `DESIGN.md`.

Commit completed changes with a Conventional Commit in English without a parenthesized scope.
