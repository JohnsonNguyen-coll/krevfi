# Krevfi Design System

## Layout

- The landing page introduces the workflow, shows a labeled market preview, and links directly to the public Funding Radar.
- The app uses horizontal navigation for Funding Radar, Pair Trade, Positions, and More. Market Making, Yield, and Rewards appear in More with a Coming soon label.
- Venue permissions belong inside the selected leg of Create Bot. Use text labels for actions and states.
- Build native keyboard interaction into controls. Keep text and actions visible with browser zoom and at narrow widths.

## Visual language

- Canvas: `#0f0e10`. Raised surface: `#171518`. Divider: `#2d282a`.
- Primary text: `#f6f0eb`. Secondary text: `#aaa39f`. Accent and primary actions: `#ffad78`.
- Use a sans-serif interface with a monospaced treatment for aligned market values. Show explicit signs and state labels.
- Use verified venue and asset marks at small uniform sizes with their original proportions. Fall back to text when a mark is unavailable.
- Use React Bits Gradient Waves in red, orange and gold in the landing hero. Keep the chart preview and looping ticker on the landing page. Respect reduced-motion settings. Keep application data in a stable reading order.

## Funding workflow

- Label settled funding and historical annualized rates. Show the selected time range and the one-leg APR basis.
- Show each leg's venue, size and actual fill separately. Label price and fee estimates and show the net unmatched quantity.
- List venue fees and Krevfi's 3 bps fee separately. State whether costs include closing. Preserve draft inputs while connecting a venue.
