// apps/solana-premium-desk/lib/trail.mjs: each token's premium over the last 7 days, for the small chart on the board.
//
// Built from the same histories as the backtest (history.mjs, backtest.mjs alignSeries): the hourly candles of the
// pool the board prices the token in today, the share's hourly Alpaca bars, the issuer's multiplier history. Only
// hours with a traded share price are points, so a weekend or a night is a gap in the line, never a premium against a
// held price. A token is recomputed at most every TRAIL_TTL_MS, in the background, a few at a time, so the board
// refresh never waits on it. What could not be built is said per token (`error`), never drawn as a flat line.

import fs from 'node:fs'
import path from 'node:path'
import { poolCandles, shareBars, multiplierUpdates, alpacaConfigured } from './history.mjs'
import { alignSeries } from './backtest.mjs'

export const TRAIL_DAYS = 7
export const TRAIL_TTL_MS = 3 * 3600e3
export const TRAIL_CONCURRENCY = 2

/** An aligned series -> [[t, premium_pct rounded to 0.01]], oldest first. */
export const toPoints = (series) => (series || []).filter((x) => Number.isFinite(x.premium_pct)).map((x) => [x.t, Math.round(x.premium_pct * 100) / 100])

export function createTrail ({ cg, dataDir, env = process.env, now = () => Date.now(), fetchImpl = fetch, log = () => {} }) {
  const file = dataDir ? path.join(dataDir, 'trails.json') : null
  let trails = {}
  try { if (file) trails = JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch (_) { trails = {} }
  let running = false

  async function one (row) {
    const nowS = Math.floor(now() / 1000)
    const fromS = nowS - TRAIL_DAYS * 86400
    const base = { mint: row.mint, pool: row.headline.pool, computed_at: new Date(now()).toISOString(), days: TRAIL_DAYS }
    const [candles, share, mult] = await Promise.all([
      poolCandles(cg, row.headline.pool, row.mint, { fromS, toS: nowS, maxPages: 1 }),
      shareBars(row.ticker, { fromS, toS: nowS, env, nowS, fetchImpl }),
      multiplierUpdates(row.symbol, { fetchImpl })
    ])
    if (!candles.ok) return { ...base, error: 'pool_candles: ' + candles.error, points: [] }
    if (!share.ok) return { ...base, error: 'share_bars: ' + share.error, points: [] }
    const updates = mult.ok ? mult.updates : [{ at_s: 0, multiplier: row.multiplier || 1, previous: row.multiplier || 1 }]
    return { ...base, points: toPoints(alignSeries(candles.candles, share.bars, updates)), multiplier: mult.ok ? 'history' : 'current' }
  }

  /** Recompute the tokens whose trail is missing, old, or priced in another pool than the board's today. */
  async function refresh (rows) {
    if (running || !alpacaConfigured(env)) return
    running = true
    try {
      const due = (rows || []).filter((r) => r?.headline?.pool && r.ticker && r.mint).filter((r) => {
        const t = trails[r.mint]
        return !t || t.pool !== r.headline.pool || now() - Date.parse(t.computed_at) > TRAIL_TTL_MS
      })
      let next = 0
      let built = 0
      const worker = async () => {
        while (next < due.length) {
          const row = due[next++]
          try { trails[row.mint] = await one(row); built++ } catch (e) { trails[row.mint] = { mint: row.mint, pool: row.headline.pool, computed_at: new Date(now()).toISOString(), error: 'failed', points: [] } }
        }
      }
      await Promise.all(Array.from({ length: TRAIL_CONCURRENCY }, worker))
      if (due.length) {
        log(`trails: ${built} of ${due.length} rebuilt`)
        if (file) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(trails)); fs.renameSync(tmp, file) }
      }
    } finally { running = false }
  }

  return { refresh, all: () => trails }
}
