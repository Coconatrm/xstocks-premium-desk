# xStocks Premium Desk

A live board of tokenized US stocks (xStocks) on Solana: for each token, the gap between its price in its Solana pool
and the share it stands for, with pool depth, the market session, a 7-day chart of the premium, the real cost to trade it now at four sizes, and a
backtest of a discount-entry rule you can rerun.

- Live: https://premiumdesk.xyz/

The first line on the page is the point of the project. It names the widest gap on the board and then prices it with a
real $1,000 Jupiter quote at that moment. Most of the time the answer is "the gap is gone": the pool price is a last
trade, not an order you can fill. The backtest says the same thing over three months of hourly pool history: before
costs some entry rules look profitable, after the pool fee and price impact none is.

Run it locally with Node 20.12 or later, no npm install:

```
node apps/solana-premium-desk/server.mjs
```

Then open `http://127.0.0.1:8787`. A CoinGecko API key is optional (`COINGECKO_API_KEY` in the environment); without it
the desk uses the public endpoints and refreshes more slowly. The full description and the stated limits are in
[apps/solana-premium-desk/README.md](apps/solana-premium-desk/README.md).

## How CoinGecko API is used

| Endpoint | For |
|--|--|
| `/coins/markets?category=xstocks-ecosystem` | the xStocks universe |
| `/coins/list?include_platform=true` | Solana mints of those coins |
| `/onchain/networks/solana/tokens/{mint}/pools` | every pool of a token: price, liquidity, volume, trades in the last hour |
| `/onchain/search/pools` | tokens trading under an official symbol with another mint (look-alikes) |
| `/onchain/networks/solana/pools/{pool}/ohlcv/hour` | hourly pool history for the backtest and the 7-day chart |

Attribution sits next to the data it covers: "Price data by CoinGecko" and "On-chain data provided by GeckoTerminal".

## How Solana is used

- **Mint accounts on chain** (`getMultipleAccounts`, jsonParsed, Token-2022 extensions): the scaled UI amount
  multiplier and any pending change to it, the pausable state, a permanent delegate, decimals and token metadata.
  The fair price is share price x multiplier; without the multiplier a stock that paid a dividend reads as a premium.
- **Jupiter** quotes, buy and sell, for the real cost of a trade now. Nothing is signed or sent.

Share prices, multipliers and the official token list come from the issuer, Backed (xStocks).

## Screenshots

| The board and the first line | A token: live quote and backtest |
|--|--|
| ![Board](docs/screenshots/desk-headline-desktop.jpg) | ![Token panel](docs/screenshots/desk-panel-dark.jpg) |

| The board, dark | Phone |
|--|--|
| ![Board dark](docs/screenshots/desk-dark-desktop.jpg) | ![Phone](docs/screenshots/desk-light-mobile.jpg) |

## Layout

- `apps/solana-premium-desk/` the desk: server, page, premium, backtest
- `apps/solana-common/` Jupiter client, limits and asset versioning shared with our other Solana app

Built for the CoinGecko x Superteam Long Tail hackathon. Nothing here is investment advice. MIT License.
