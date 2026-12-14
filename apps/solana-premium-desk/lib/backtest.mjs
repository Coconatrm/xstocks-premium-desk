// apps/solana-premium-desk/lib/backtest.mjs: "buy at a discount of X, exit when it closes to Y", on real hourly history.
//
// Pure. Inputs are series already fetched: a pool's hourly candles (CoinGecko onchain OHLCV, USD price of our token),
// the share's hourly bars (Alpaca), the token's multiplier history (Backed multiplierUpdates).
//
// What keeps the numbers honest:
//   - NO LOOK-AHEAD. A signal is read at the close of hour t and filled at the close of the NEXT hour that has both a
//     pool candle and a share bar. The exit is filled the same way.
//   - ONLY HOURS WITH A TRADED SHARE PRICE. A weekend or overnight hour has no share bar, so it never opens a trade:
//     the desk does not measure a premium against a held price and call it an opportunity. A position open across a
//     weekend stays open and is marked.
//   - COSTS ON EVERY FILL: the pool fee (an assumption, stated, since CoinGecko does not report a pool's fee tier) and a
//     price-impact estimate from the order size against the pool's depth (2 x size / depth, the constant-product first
//     order; a concentrated pool can be better or worse, stated). Both are shown next to each result.
//   - ONE VENUE PER TOKEN, ABOVE THE FLOOR. The trades happen in one pool: the deepest one at or above the board's
//     liquidity floor (MIN_POOL_LIQUIDITY_USD), the same pool whose premium the board shows. A pool under the floor is
//     never a venue (11.12: running every pool as its own venue put trades into $166-$5k pools at up to 50% cost a side,
//     and those trades dominated the summaries). Pools left out are listed with their depth.
//   - WHAT IS NOT KNOWN IS SAID. CoinGecko gives no pool depth history, so the venue is chosen by depth TODAY: a pool
//     that was deep earlier and has since drained cannot be priced for cost and is listed, not traded (survivorship,
//     stated in the result). A position open when the venue's candles stop is closed at its last price and marked
//     `pool_died`.
//   - NO FITTED PARAMETER IS A RESULT. The whole grid is returned; nothing is ranked. Each cell is shown for the first
//     and the second half of the window separately, so a cell that only worked once is visible as such.
//   - THE STOCK MOVES TOO. A long token position carries the share's own move. Each trade reports the premium it
//     captured (points of premium) apart from its dollar return, so a win from a rising stock is not read as a premium
//     that closed.

import { MIN_POOL_LIQUIDITY_USD } from './premium.mjs'

export const DEFAULTS = Object.freeze({ feePct: 0.25, sizeUsd: 1000, maxHoldH: 72 })
export const GRID_ENTRY = Object.freeze([0.25, 0.5, 1, 2]) // enter when premium <= -X %
export const GRID_EXIT = Object.freeze(['par', 'half']) // exit at premium >= 0, or >= -X/2
const DIED_GAP_S = 48 * 3600
// The board's floor: a pool under it is never a premium and never a trade venue.
export { MIN_POOL_LIQUIDITY_USD }

/** The multiplier in force at unix second t from Backed's update list. No list: 1 (stated by the caller). */
export function multiplierAtTime (updates, t) {
  const u = (updates || []).filter((x) => Number.isFinite(x.at_s) && x.multiplier > 0).sort((a, b) => a.at_s - b.at_s)
  if (!u.length) return 1
  let m = u[0].previous > 0 ? u[0].previous : 1
  for (const x of u) { if (x.at_s <= t) m = x.multiplier; else break }
  return m
}

/** Aligned hourly series: [{ t, pool, share, m, premium_pct }] for hours present in both, oldest first. */
export function alignSeries (poolCandles, shareBars, multUpdates) {
  const share = new Map((shareBars || []).filter((b) => b.c > 0).map((b) => [b.t - (b.t % 3600), b.c]))
  const out = []
  for (const c of (poolCandles || []).filter((x) => x.c > 0).sort((a, b) => a.t - b.t)) {
    const t = c.t - (c.t % 3600)
    const s = share.get(t)
    if (!s) continue
    const m = multiplierAtTime(multUpdates, t)
    out.push({ t, pool: c.c, share: s, m, premium_pct: (c.c / (s * m) - 1) * 100 })
  }
  return out
}

export const impactPct = (sizeUsd, depthUsd) => (depthUsd > 0 ? Math.min(50, (2 * sizeUsd / depthUsd) * 100) : 50)

/**
 * Run one rule on one aligned series.
 * @returns {{ trades: Array, open: object|null }}
 */
export function runRule (series, { entryPct, exit, feePct = DEFAULTS.feePct, sizeUsd = DEFAULTS.sizeUsd, maxHoldH = DEFAULTS.maxHoldH, depthUsd, lastCandleT = null, nowS = null }) {
  const cost = feePct + impactPct(sizeUsd, depthUsd) // per side, %
  const exitAt = exit === 'par' ? 0 : -entryPct / 2
  const trades = []
  let pos = null, pendingEntry = false, pendingExit = null
  for (let i = 0; i < series.length; i++) {
    const p = series[i]
    if (pos && i > 0 && p.t - series[i - 1].t > 6 * 3600) pos.spans_closed = true
    if (pos && pendingExit) {
      trades.push(close(pos, p, pendingExit, cost)); pos = null; pendingExit = null
    } else if (!pos && pendingEntry) {
      pos = { t: p.t, px: p.pool, prem: p.premium_pct, share: p.share, m: p.m, spans_closed: false }; pendingEntry = false
    }
    if (pos) {
      if (p.premium_pct >= exitAt) pendingExit = 'target'
      else if (p.t - pos.t >= maxHoldH * 3600) pendingExit = 'max_hold'
    } else if (!pendingEntry && p.premium_pct <= -entryPct) pendingEntry = true
  }
  let open = null
  if (pos) {
    const last = series[series.length - 1]
    // Died: the pool's own candles stopped two days before the window's end, and this position was open at the end.
    const died = lastCandleT != null && nowS != null && lastCandleT < nowS - DIED_GAP_S && last.t >= lastCandleT - 3600
    if (died) trades.push(close(pos, last, 'pool_died', cost))
    else open = { entered_at: pos.t, premium_at_entry: round(pos.prem) }
  }
  return { trades, open, cost_per_side_pct: round(cost, 3), exit_at_pct: exitAt }
}

function close (pos, p, why, cost) {
  const entry = pos.px * (1 + cost / 100), exitPx = p.pool * (1 - cost / 100)
  return {
    entered_at: pos.t, exited_at: p.t, hours: Math.round((p.t - pos.t) / 3600), why,
    return_pct: round((exitPx / entry - 1) * 100, 3),
    gross_return_pct: round((p.pool / pos.px - 1) * 100, 3), // before fee and impact: what the costs are measured against
    premium_captured_pts: round(p.premium_pct - pos.prem, 3),
    share_move_pct: round(((p.share * p.m) / (pos.share * pos.m) - 1) * 100, 3),
    spans_closed_market: pos.spans_closed,
  }
}

const round = (x, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null)
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2 }

export function summarize (trades) {
  const r = trades.map((t) => t.return_pct), c = trades.map((t) => t.premium_captured_pts)
  return {
    trades: trades.length,
    wins: trades.filter((t) => t.return_pct > 0).length,
    median_return_pct: round(median(r), 3),
    median_gross_return_pct: round(median(trades.map((t) => t.gross_return_pct)), 3),
    mean_return_pct: r.length ? round(r.reduce((a, b) => a + b, 0) / r.length, 3) : null,
    worst_return_pct: r.length ? round(Math.min(...r), 3) : null,
    median_premium_captured_pts: round(median(c), 3),
    died: trades.filter((t) => t.why === 'pool_died').length,
    spans_closed: trades.filter((t) => t.spans_closed_market).length,
  }
}

/** The trade venue: the deepest pool at or above the floor (depth today). Null when none clears it. */
export function pickVenue (pools, minDepthUsd = MIN_POOL_LIQUIDITY_USD) {
  return [...(pools || [])].filter((p) => (p.depth_usd || 0) >= minDepthUsd).sort((a, b) => b.depth_usd - a.depth_usd)[0] || null
}

/**
 * The whole grid in ONE venue (pickVenue), split into the first and second half of the window.
 * pools: [{ pool, dex, depth_usd, series, last_candle_t }]; the venue needs a series, the others may have none.
 */
export function runGrid (pools, opts = {}) {
  const minDepthUsd = opts.minDepthUsd ?? MIN_POOL_LIQUIDITY_USD
  const venue = pickVenue(pools, minDepthUsd)
  const excluded = (pools || []).filter((p) => p !== venue).map((p) => ({ pool: p.pool, dex: p.dex, depth_usd: p.depth_usd, why: (p.depth_usd || 0) < minDepthUsd ? 'under_floor' : 'not_deepest' }))
  const base = { min_depth_usd: minDepthUsd, excluded }
  if (!venue || !venue.series?.length) return { ...base, cells: [], window: null, venue: null, pools: [] }
  const ts = venue.series.map((x) => x.t)
  const from = Math.min(...ts), to = Math.max(...ts), mid = from + (to - from) / 2
  const cells = []
  for (const entryPct of GRID_ENTRY) {
    for (const exit of GRID_EXIT) {
      const r = runRule(venue.series, { ...opts, entryPct, exit, depthUsd: venue.depth_usd, lastCandleT: venue.last_candle_t })
      const trades = r.trades.map((t) => ({ ...t, pool: venue.pool }))
      const first = trades.filter((t) => t.entered_at < mid), second = trades.filter((t) => t.entered_at >= mid)
      cells.push({ entry_pct: entryPct, exit, first_half: summarize(first), second_half: summarize(second), open_positions: r.open ? 1 : 0, trades })
    }
  }
  const cost = round((opts.feePct ?? DEFAULTS.feePct) + impactPct(opts.sizeUsd ?? DEFAULTS.sizeUsd, venue.depth_usd), 3)
  const v = { pool: venue.pool, dex: venue.dex, depth_usd: venue.depth_usd, hours: venue.series.length, cost_per_side_pct: cost }
  return {
    ...base,
    window: { from, to, split_at: Math.round(mid) },
    assumptions: { fee_pct_per_side: opts.feePct ?? DEFAULTS.feePct, size_usd: opts.sizeUsd ?? DEFAULTS.sizeUsd, max_hold_h: opts.maxHoldH ?? DEFAULTS.maxHoldH, impact: '2 x size / pool depth today, per side', venue: 'deepest pool at or above the floor, by depth today' },
    venue: v,
    pools: [v],
    cells,
  }
}
