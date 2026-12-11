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

Open the Vite URL for the landing page or append `/app` for Funding Radar. The included Vite middleware provides the read-only funding API locally. Use `npm run preview` to preview the production build with the same middleware.

Set `VITE_PRIVY_APP_ID` in `.env` to enable sign-in. Add the browser origin in the Privy dashboard. The app ID is public. Keep any Privy app secret and exchange credentials outside frontend environment variables.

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

Mainnet is the default endpoint for quotes and account connections. Live order submission remains disabled until a trading account and specific order are authorized. A real account connection requires the Privy app ID and an authorized venue account. `KREVFI_ENABLE_ORDERS=true` with `KREVFI_TRADE_NETWORK=testnet` enables test-network submission. Market quotes and venue states can change independently. Refresh both legs from Positions after submission, especially if the request outcome is unknown.
