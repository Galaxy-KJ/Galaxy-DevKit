# SDEX quote impact and slippage

```typescript
import { SdexProtocol, TESTNET_CONFIG, Asset } from '@galaxy-kj/core-defi-protocols';

const sdex = new SdexProtocol({
  protocolId: 'sdex',
  name: 'Stellar DEX',
  network: TESTNET_CONFIG,
  contractAddresses: {},
  metadata: {},
  slippageTolerance: 0.01,
});
await sdex.initialize();
const xlm: Asset = { code: 'XLM', type: 'native' };
const usdc: Asset = {
  code: 'USDC',
  issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  type: 'credit_alphanum4',
}; // Replace with the issuer of a liquid asset on your chosen network.

const quote = await sdex.getSwapQuote(xlm, usdc, '100', 0.02);
// quote.minimumReceived allows 2% slippage, overriding the configured 1%.
// Pass quote.minimumReceived to swap() as its minAmountOut argument.
```

The fourth argument and `ProtocolConfig.slippageTolerance` accept finite numbers
from 0 through 0.5 inclusive. Zero disables slippage allowance. If neither is
provided, the adapter uses `DEFAULT_SLIPPAGE` (0.01). The minimum is
`amountOut * (1 - slippageTolerance)`, rounded down to seven decimal places with
decimal arithmetic. Slippage is an execution allowance; it does not change the
quoted amount or estimated impact.

Execution price is `amountOut / amountIn`, in output units per input unit.
Impact is `(spotPrice - executionPrice) / spotPrice * 100`; a value of `5` means
5%, consistent with other adapters and the aggregator. A negative value records
price improvement relative to the reference snapshot.

- Direct paths have no intermediate assets. Their reference is the best bid in
  `order_book(tokenIn, tokenOut)`: selling the base consumes bids. A reversed
  trade queries the reversed book, preserving output/input price orientation.
- Multi-hop paths use a second strict-send query at 0.1% of the input, capped at
  one source unit and floored at one stroop (0.0000001). Only a result with the
  same ordered intermediate assets and issuers supplies the reference price.

This is an estimate, not an atomic snapshot: the two queries may observe changing
liquidity. Small probes retain some impact, and seven-decimal destination rounding
can make very low-priced routes unquotable. A missing best bid, missing matching
probe route, zero/non-finite reference, or failed Horizon request rejects the quote.
Direct routes available only through liquidity pools without a bid are also
unquotable by this estimator. Callers should handle venue failure instead of
assuming zero impact. The aggregator ranks output amounts, which already include
impact; it must not deduct the percentage again.

Horizon references: [order-book prices](https://developers.stellar.org/docs/data/apis/horizon/api-reference/aggregations/order-books/object)
and [strict-send paths](https://developers.stellar.org/docs/data/apis/horizon/api-reference/list-strict-send-payment-paths).
