# xStocks Premium Desk

Public desk: https://premiumdesk.xyz/

For agent-side pre-trade checks, see Agent Ward at https://agentward.trade/.

**What a tokenized stock costs in its Solana pools against the share it stands for, and what could make that number
wrong.**

xStocks are tokenized shares on Solana (NVDAx, TSLAx, CRCLx and many more). A token's pool price drifts above or below
the share it represents. The desk shows that premium or discount for every xStock, puts the risk next to every number,
shows what a real trade would cost right now, and tests the obvious idea "buy the discount, sell at par" on history,
with costs, in a way that cannot flatter it.

It is a pre-trade check, not a signal. Its most common answer is that the discount does not survive the cost of
trading it.

**Beyond a premium tracker.** A tokenized-asset premium tracker is one of the track's starter ideas. This desk adds
what decides whether that premium is real: identity from the issuer's own list (a token named "Tesla xStock" with
another mint is not one), the Token-2022 multiplier read on chain and cross-checked with the issuer (a dividend payer
otherwise shows a "premium" that is pure arithmetic, see *Numbers we checked*), a headline pool that has actually
traded in the last hour, the share price read again at quote time, and the real execution cost from Jupiter next to
every number.

**Where the data misleads, and what catches it.** Every row of this table is something the obvious reading of the
same data gets wrong. The page counts each one live ("Caught on this board right now"), and each token's detail shows
its premium read the obvious ways next to the desk's own.

| What misleads | The obvious reading | What the desk does |
|--|--|--|
| A token holds more than one share (splits, dividends paid as shares) | After a 10-for-1 split the pool trades near ten shares' price, read as a premium of about 900% | Reads the Token-2022 multiplier on chain, cross-checks it with the issuer, gives no premium when they disagree |
| A deep-looking pool nobody trades | GeckoTerminal still lists its liquidity; its price is wherever the last trade left it, sometimes hundreds of times the share | The headline pool must have traded in the last hour; a pool with no trade in 24 h is never compared |
| A small pool | A pool of a few thousand dollars reads tens of percent off | A pool under $10,000 sets no premium; under $50,000 is marked thin |
| The all-venue price | CoinGecko's coin price blends every market the token trades on, not the pool you would trade in | The premium is read in the Solana pool; the all-venue price is shown beside it, not used |
| The share price outside market hours | A premium against a held price | The session is labelled; while the market is closed the first card says so, and when it prices live again |
| A lookalike token | A token named like an xStock, with another mint | Identity comes from the issuer's published list; lookalikes are searched by symbol and named |
| A pool print is not a trade | The board's premium | A real Jupiter quote, at four sizes, says how much of it a trade keeps |

Built for the Long Tail hackathon (CoinGecko API x Superteam), Trading and Financial Markets track. New work, built
from 1 December 2026.

## Run it

```
node apps/solana-premium-desk/server.mjs
```

Open `http://127.0.0.1:8787`. Node 20.12 or later (the `.env` file is read with `process.loadEnvFile`, added in
20.12), no npm install needed.

- With no key it runs on the public CoinGecko API: 12 tokens, a slower first board.
- With a CoinGecko key it runs 60 tokens and refreshes every 5 minutes. Copy `.env.example` to `.env` beside
  `server.mjs` and fill in what you have; every variable is optional. Keys are read from the environment only and never
  printed.
- The backtest needs share price history from Alpaca Market Data (a free account). Without it everything else works.

## What it shows

**The board.** Every xStock with its deepest pool against a dollar stable or SOL, the pool price, the share price
times the token's multiplier, and the premium.

**Risk next to every number:**
- pool depth; pools under $10,000 never set a premium, pools under $50,000 are marked thin;
- freshness of the share price, and the US market session (open, pre or post market, overnight, weekend, holiday);
  outside the session the share price is the last trade and the board says so;
- the issuer's official list: a token that is not on it, or is halted, is flagged red; tokens trading under an
  official symbol with another mint can be searched;
- the mint on chain: paused, a permanent delegate, a pending multiplier change;
- pools of the same token that disagree with each other.

**Cost to trade now.** For a token on the board, a real Jupiter quote for $1,000 or $10,000, buy or sell: the price,
its cost against the pool price, and the premium or discount left after that cost. Nothing is signed or sent.

**How far the gap holds.** The same Jupiter quote at $1,000, $10,000, $50,000 and $100,000, for the side that would
capture the gap, and one sentence: the largest size where the gap is still there after the trade, and the first where it
is gone. On a click, since four quotes spend the page's quote allowance.

**7 days.** A small chart per row: the premium in each hour the share traded over the last week (pool candles from
CoinGecko, share bars from Alpaca, the issuer's multiplier history). Nights and weekends are left out rather than drawn
flat, the line is smoothed, and the dashed line is no premium. Its tooltip gives the raw first, last, lowest and highest
hour. Rebuilt in the background every few hours; a token whose history could not be read shows "no history".

**Backtest: buy at a discount, exit when it closes.**
- Entry at a discount of 0.25%, 0.5%, 1% or 2%; exit at par or at half the entry discount; at most 72 hours. The
  whole grid is shown. Nothing is fitted, ranked or picked.
- The window is split into a first and a second half, and both are reported side by side: a rule that only works in
  one half is visible as such.
- Trades happen in one pool per token: the deepest dollar pool holding at least $10,000 today, the pool the board
  prices. Every other pool is named in the result as left out, with the reason (under the floor, or shallower).
- A position open when the pool's history stops is closed at its last price and marked as a dead pool.
- Costs are in every trade: a fee per side and a price impact of 2 x order size / pool depth, per side. Both are
  assumptions; the "Cost to trade now" box shows the real cost today next to them. The return before costs is shown
  beside the return after them, so the effect of the cost assumption is visible.
- The share's own move during a trade is reported apart from the premium captured.
- Fills are one hour after the signal, and only hours with a share price count.
- Fills are at the pool's hourly prints. Those are prices trades printed, not prices an order of a given size would
  get: the impact model stands in for that, and the live quote shows how far apart they are today.

## Numbers we checked

Why the share price is multiplied before the premium is taken, on one live row (MSFTx, board of 14 Dec 2026 15:00 UTC):

| | |
|--|--|
| Issuer's share quote (MSFT) | $439.07 |
| Multiplier, issuer and mint on chain | 1.007261 |
| Fair price of one raw token: share x multiplier | $442.26 |
| Pool price (CoinGecko onchain) | $441.65 |
| Premium with the multiplier | -0.14% |
| Premium if the multiplier is left out | +0.59% |

CoinGecko's on-chain price is the price of one raw token, and one raw token stands for `multiplier` shares after
dividends. Leaving the multiplier out turns a small discount into a premium of more than half a point that does not
exist. `PRICE_BASIS = 'raw'` in `lib/premium.mjs` encodes this; the tests in `tests/core.test.mjs` hold it.

## How CoinGecko API is used

| Endpoint | For |
|--|--|
| `/coins/markets?category=xstocks-ecosystem` | the xStocks universe |
| `/coins/list?include_platform=true` | Solana mints of those coins |
| `/onchain/networks/solana/tokens/{mint}/pools` | every pool of a token: price, liquidity, volume, activity |
| `/onchain/search/pools` | tokens trading under an official symbol with another mint |
| `/onchain/networks/solana/pools/{pool}/ohlcv/hour` | hourly pool history for the 7-day chart and the backtest |

Data shown is attributed: "Price data by CoinGecko", "On-chain data by GeckoTerminal".

## How Solana is used

- **Mint accounts on chain** (`getMultipleAccounts`, jsonParsed, Token-2022): the scaled UI amount multiplier and its
  pending change, pausable state, permanent delegate, decimals, token metadata.
- **Jupiter** quotes for the real cost of a trade today.

Share prices, multipliers and the official token list come from the issuer, Backed (xStocks).

## Limits, stated

- CoinGecko has no history of pool depth, so the backtest's venue is chosen by depth today. A pool that was deep and
  later drained is listed, not traded: the backtest sees survivors.
- The cost model is an assumption. The live Jupiter quote is the check on it, for today only.
- A deep pool that nobody trades keeps its last price. The headline uses the deepest pool that traded in the last
  hour, and says so with an amber flag when none did.
- Outside US market hours the premium is measured against the last share trade, which can be hours old.
- Nothing here is investment advice, and the desk makes no claim that any rule earns money.

## Tests

Every file in `tests/` runs with plain `node`, for example `node apps/solana-premium-desk/tests/backtest.test.mjs`.

## Layout

```
apps/solana-premium-desk/
  server.mjs            the page and /api/board, /api/quote, /api/backtest, /api/lookalikes, /api/health
  public/               the page (vanilla JS, text only)
  lib/premium.mjs       the premium and its flags
  lib/desk.mjs          the board
  lib/backtest.mjs      the backtest rule, grid and halves
  lib/backtest-run.mjs  history fetch and the venue
  lib/coingecko.mjs, pools.mjs, solana-mint.mjs, backed.mjs, reference.mjs, session.mjs, history.mjs
apps/solana-common/lib/jupiter.mjs   Jupiter quotes (shared)
```
