// apps/solana-premium-desk/lib/backtest-run.mjs: fetch the histories for one token and run the grid (backtest.mjs).
//
// Pools: every pool against a dollar stable or SOL that CoinGecko lists for the token (up to 3 pages), whatever its
// depth today, so drained pools are in the run. What CoinGecko no longer lists at all cannot be run; the result says so.
// Results are cached in DESK_DATA_DIR for CACHE_MS: a backtest is not re-fetched on every click.

import fs from 'node:fs'
import path from 'node:path'
import { tokenPools } from './coingecko.mjs'
import { poolRows } from './pools.mjs'
import { poolCandles, shareBars, multiplierUpdates, alpacaConfigured } from './history.mjs'
import { alignSeries, runGrid, MIN_POOL_LIQUIDITY_USD } from './backtest.mjs'

export const CACHE_MS = 6 * 3600e3

export function createBacktester ({ cg, dataDir, env = process.env, now = () => Date.now(), days, fetchImpl = fetch }) {
  const windowDays = days || (cg.plan === 'public' ? 30 : 90)
  const maxPools = cg.plan === 'public' ? 3 : 12
  const inflight = new Map()

  async function compute (token) {
    const nowS = Math.floor(now() / 1000)
    const fromS = nowS - windowDays * 86400
    const notes = []
    if (!alpacaConfigured(env)) return { ok: false, error: 'alpaca_not_configured', note: 'The backtest needs share history from Alpaca (ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY). The board works without it.' }
    const [share, mult] = await Promise.all([shareBars(token.ticker, { fromS, toS: nowS, env, nowS, fetchImpl }), multiplierUpdates(token.symbol, { fetchImpl })])
    if (!share.ok) return { ok: false, error: share.error }
    if (!mult.ok && !(token.multiplier > 0)) return { ok: false, error: 'no_multiplier' }
    if (!mult.ok) notes.push('Multiplier history unavailable: the current multiplier applies to the whole window.')
    const rows = []
    for (let page = 1; page <= 3; page++) {
      const r = await tokenPools(cg, token.mint, page)
      if (!r.ok) return { ok: false, error: r.error }
      const rawCount = Array.isArray(r.body?.data) ? r.body.data.length : 0
      const got = poolRows(r.body, token.mint)
      rows.push(...got)
      if (rawCount < 20) break
    }
    // Every dollar pool is listed; candles are fetched for the venue only (the deepest at or above the floor; the next
    // one when the deepest has no candles). runGrid decides the venue again, from the same rule.
    const updates = mult.ok ? mult.updates : [{ at_s: 0, multiplier: token.multiplier || 1, previous: token.multiplier || 1 }]
    const pools = rows.filter((x) => x.dollar_pool).map((p) => ({ pool: p.pool, dex: p.dex, depth_usd: p.liquidity_usd || 0, series: null, last_candle_t: null }))
    const candidates = pools.filter((p) => p.depth_usd >= MIN_POOL_LIQUIDITY_USD).sort((a, b) => b.depth_usd - a.depth_usd).slice(0, maxPools)
    const tried = []
    let candleFailures = 0
    for (const p of candidates) {
      const c = await poolCandles(cg, p.pool, token.mint, { fromS, toS: nowS, maxPages: Math.ceil(windowDays * 24 / 1000) })
      if (c.ok && c.candles.length) { p.series = alignSeries(c.candles, share.bars, updates); p.last_candle_t = c.candles.at(-1).t; break }
      if (!c.ok && c.error === 'candles_unreadable') return { ok: false, error: 'candles_unreadable' }
      if (!c.ok) candleFailures++
      notes.push(`${p.dex} ${p.pool}: no candles (${c.error || 'empty'}), next pool tried`)
      tried.push(p)
    }
    if (candidates.length && candleFailures === candidates.length) return { ok: false, error: 'candles_unavailable' }
    const grid = runGrid(pools.filter((p) => !tried.includes(p)), { nowS })
    if (!grid.venue) notes.push(`No pool at or above $${MIN_POOL_LIQUIDITY_USD} with candles: nothing to trade.`)
    notes.push('The venue is chosen by depth today: CoinGecko gives no depth history, so a pool that drained earlier is listed, not traded.')
    return {
      ok: true, mint: token.mint, symbol: token.symbol, ticker: token.ticker, computed_at: new Date(now()).toISOString(), window_days: windowDays,
      input_multiplier: token.multiplier ?? null,
      sources: { pools: 'CoinGecko onchain OHLCV (GeckoTerminal), hourly', share: `Alpaca ${share.feed} hourly bars, raw`, multiplier: mult.ok ? 'Backed multiplierUpdates' : 'current multiplier only' },
      notes, ...grid,
    }
  }

  async function run (token) {
    const file = path.join(dataDir, `backtest-${token.mint}.json`)
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'))
      const sameInput = c.mint === token.mint && c.symbol === token.symbol && c.ticker === token.ticker && c.input_multiplier === (token.multiplier ?? null)
      if (sameInput && now() - Date.parse(c.computed_at) < CACHE_MS) return c
    } catch (_) {}
    if (inflight.has(token.mint)) return inflight.get(token.mint)
    const p = compute(token).then((r) => {
      if (r.ok) { try { fs.writeFileSync(file, JSON.stringify(r)) } catch (_) {} }
      return r
    }).finally(() => inflight.delete(token.mint))
    inflight.set(token.mint, p)
    return p
  }
  return { run, windowDays }
}
