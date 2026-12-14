# xStocks Premium Desk

A live board of tokenized US stocks (xStocks) on Solana: for each token, the gap between its on-chain price and the
share price, with pool depth, the real cost to trade it now, and a backtest of a discount-entry rule you can rerun.

- Live: https://premiumdesk.xyz/

Run it locally with Node 20 or later, no npm install:

```
node apps/solana-premium-desk/server.mjs
```

Then open `http://127.0.0.1:8787`. What the board shows, how the CoinGecko API and Solana are used, and the stated
limits are in [apps/solana-premium-desk/README.md](apps/solana-premium-desk/README.md).

## Screenshots

| The board, light | The board, dark | Phone |
|--|--|--|
| ![Board](docs/screenshots/desk-light-desktop.jpg) | ![Board dark](docs/screenshots/desk-dark-desktop.jpg) | ![Phone](docs/screenshots/desk-light-mobile.jpg) |

## Layout

- `apps/solana-premium-desk/` the desk: server, page, premium, backtest
- `apps/solana-common/` Jupiter client, limits and asset versioning shared with our other Solana app

Built for the CoinGecko x Superteam Long Tail hackathon. Nothing here is investment advice. MIT License.
