# Market Making

Open /app/market-making and choose a venue. Funding Arbitrage and Market Making use the same encrypted connection per user, network and venue. Never paste a primary wallet key. Check the active venue account and fee schedule before confirming.

The mainnet adapter set includes TradeXYZ, Lighter, Ondo, RISEx, Reya, Arcus, QFEX, TxFlow, Decibel and Bullet. Server prerequisites are the same as Pair Trade, including the Lighter signer and the Decibel node key. A public order book does not verify trading permissions. Authenticated execution and cancellation require separate venue validation before production use.

## Session behavior

- Only one maker session can run per user. Start flat with no working orders. The same venue and market cannot be used for an active pair.
- The side budget is divided across one to three levels. The fixed initial base limit and the current USD limit both apply. Lot size, tick size and available inventory can suppress levels.
- Smart spread adds an exponentially weighted absolute mid-price change to the base distance, capped at twice the base distance. Inventory balancing skews prices toward the reducing side.
- Orders are post-only. The service persists identifiers before submission and checks terminal quantities before replacement. All ten venues retain an unchanged quote set when the venue confirms each order ID, side, price and remaining size, inventory matches, and the margin and risk checks pass. This path writes one session update per cycle. A changed or incomplete set goes through cancellation and reconciliation before replacement. Decibel uses separate Aptos transactions.
- The session estimate marks confirmed fills at the current mid and models fees from the configured rates. Rates default to 2 maker and 5 taker bps and must be checked against the account. Funding, gas and unconfirmed fills are excluded. Volume tracking is not proof of rewards eligibility.
- Loss checks are periodic. Latency, partial fills and market moves can cause losses beyond the threshold. By default, stopping cancels quotes and leaves positions open. Optional Wind Down attempts one reduce-only IOC exit within the chosen slippage limit after reconciliation. Verify any remaining exposure directly on the venue.
- Resting orders can survive a server outage. If cancellation is pending, check the venue immediately. Never assume that an unavailable API or a disconnected browser cancels an order.

## Verification

Run npm test and npm run build. The tests use isolated credentials and fixtures. The public mm-book endpoint takes venue and asset query parameters. Before relying on live trading, separately verify order acknowledgement, partial fills, targeted cancellation, signer permissions and reduce-only execution on each venue.
