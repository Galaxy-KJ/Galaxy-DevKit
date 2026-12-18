# Changelog

## Unreleased

### Security

- Require Next.js 15.5.28 or newer in DApp templates and refresh the workspace
  lockfile to address GHSA-2464-fhr4-w9xw and GHSA-p3m5-59mp-jv5r.

### CLI deployment

- Replace simulated deployments with `galaxy deploy contract <name> --network testnet`.
  Requires Stellar CLI, Rust, and a funded `STELLAR_SECRET_KEY` environment variable.
  Builds WASM and reports the confirmed contract ID and transaction hash.
- Remove the simulated `--verify`, `--gas-limit`, and application deployment paths.
  Legacy `--env` and `--contract` options are replaced by the contract subcommand;
  application hosting must use the hosting provider's own tools.

### Analytics

- Replace the fabricated `PnL (simulated)` KPI (cost basis assumed at 90% of the
  current value) with a real average-cost basis built from Horizon account history:
  payments, trades and liquidity-pool effects, plus Blend supply/withdraw events
  when a source is available. Every leg is priced in USD at its event time through
  the CoinGecko-backed event-day oracle; stablecoins resolve at par.
- Walk Horizon with cursor pagination and a page cap, caching each resource per
  wallet with in-flight de-duplication, and fill the cost-basis tile after first
  paint so loading history never blocks the dashboard.
- Render `—` with an explanatory tooltip whenever the history is truncated, a leg
  cannot be priced, or the walk fails; no fallback factor exists.

