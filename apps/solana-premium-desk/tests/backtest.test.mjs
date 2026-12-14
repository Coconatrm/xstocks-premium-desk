// apps/solana-premium-desk/tests/backtest.test.mjs: the backtest engine on synthetic series (no network).
//
// Run: node apps/solana-premium-desk/tests/backtest.test.mjs

import { multiplierAtTime, alignSeries, runRule, runGrid, pickVenue, summarize, impactPct, GRID_ENTRY, GRID_EXIT, MIN_POOL_LIQUIDITY_USD } from '../lib/backtest.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const l = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(l); console.log(l)
}
const H = 3600
const T0 = 1_800_000_000 - (1_800_000_000 % H)

console.log('multiplier history')
const ups = [{ at_s: T0 + 10 * H, multiplier: 1.02, previous: 1.01 }, { at_s: T0 + 20 * H, multiplier: 1.03, previous: 1.02 }]
check('before the first update: its previous value', multiplierAtTime(ups, T0) === 1.01)
check('between updates: the earlier one', multiplierAtTime(ups, T0 + 15 * H) === 1.02)
check('at the activation hour: the new one', multiplierAtTime(ups, T0 + 20 * H) === 1.03)
check('no history: 1', multiplierAtTime([], T0) === 1)

console.log('alignment')
{
  const pool = [{ t: T0, c: 101 }, { t: T0 + H, c: 102 }, { t: T0 + 2 * H, c: 103 }]
  const share = [{ t: T0, c: 100 }, { t: T0 + 2 * H, c: 100 }] // hour 1 has no share bar (closed)
  const s = alignSeries(pool, share, [])
  check('only hours with both prices', s.length === 2 && s[0].t === T0 && s[1].t === T0 + 2 * H)
  check('premium against share x multiplier', Math.abs(alignSeries([{ t: T0, c: 102 }], [{ t: T0, c: 100 }], [{ at_s: T0 - H, multiplier: 1.02, previous: 1 }])[0].premium_pct) < 1e-9)
}

console.log('one rule')
const mk = (prems, { share = 100, start = T0 } = {}) => prems.map((p, i) => ({ t: start + i * H, pool: share * (1 + p / 100), share, m: 1, premium_pct: p }))
{
  // -1.5 at hour 1 is the signal; the fill is hour 2 (-1.4); premium 0 at hour 4 is the exit signal; fill at hour 5.
  const s = mk([0, -1.5, -1.4, -0.8, 0, 0.1, 0.1])
  const r = runRule(s, { entryPct: 1, exit: 'par', depthUsd: 1e9, feePct: 0 })
  check('one trade', r.trades.length === 1, JSON.stringify(r.trades))
  const t = r.trades[0]
  check('entry is filled the hour AFTER the signal, not at the signal', t.entered_at === T0 + 2 * H)
  check('exit is filled the hour after the exit signal', t.exited_at === T0 + 5 * H)
  check('premium captured is exit minus entry premium', Math.abs(t.premium_captured_pts - 1.5) < 1e-9)
  const costly = runRule(s, { entryPct: 1, exit: 'par', depthUsd: 1e9, feePct: 1 }).trades[0]
  check('fees come off the return on both sides', costly.return_pct < t.return_pct - 1.9)
  check('the before-costs return is kept beside it', Math.abs(costly.gross_return_pct - t.gross_return_pct) < 1e-9 && costly.gross_return_pct > costly.return_pct)
  check('a thin pool costs more than a deep one', runRule(s, { entryPct: 1, exit: 'par', depthUsd: 10_000, feePct: 0 }).trades[0].return_pct < t.return_pct)
  check('no signal, no trade', runRule(mk([0, -0.1, 0.2]), { entryPct: 1, exit: 'par', depthUsd: 1e9 }).trades.length === 0)
  const held = runRule(mk([0, -2, -2, -2, -2, -2, -2]), { entryPct: 1, exit: 'par', depthUsd: 1e9, maxHoldH: 2 })
  check('max hold closes a position that never converges', held.trades[0]?.why === 'max_hold')
  const open = runRule(mk([0, -2, -2, -2]), { entryPct: 1, exit: 'par', depthUsd: 1e9, maxHoldH: 99 })
  check('a position still open at the end is reported open, not as a result', open.trades.length === 0 && open.open)
  const lastT = T0 + 3 * H
  const died = runRule(mk([0, -2, -2, -2]), { entryPct: 1, exit: 'par', depthUsd: 1e9, maxHoldH: 99, lastCandleT: lastT, nowS: lastT + 5 * 86400 })
  check('a pool whose candles stopped closes the position as pool_died', died.trades[0]?.why === 'pool_died')
  const gap = [...mk([0, -2, -1.5]), ...mk([0.2, 0.2], { start: T0 + 70 * H })]
  check('a position held across a closed market is marked', runRule(gap, { entryPct: 1, exit: 'par', depthUsd: 1e9 }).trades[0]?.spans_closed_market === true)
  const exitGap = [...mk([0, -2, -1, 0.2]), ...mk([0.3], { start: T0 + 70 * H })]
  check('a gap before the exit fill marks the closed market span', runRule(exitGap, { entryPct: 1, exit: 'par', depthUsd: 1e9 }).trades[0]?.spans_closed_market === true)
  check('a stock rally is reported apart from the premium', (() => { const s2 = mk([0, -2, -2]).concat([{ t: T0 + 3 * H, pool: 110 * 1.0, share: 110, m: 1, premium_pct: 0 }, { t: T0 + 4 * H, pool: 110, share: 110, m: 1, premium_pct: 0 }]); const tr = runRule(s2, { entryPct: 1, exit: 'par', depthUsd: 1e9, feePct: 0 }).trades[0]; return tr.share_move_pct > 9 && tr.premium_captured_pts < 3 })())
}

console.log('impact and summary')
check('impact is 2 x size / depth', Math.abs(impactPct(1000, 200_000) - 1) < 1e-9)
check('no depth: capped, never free', impactPct(1000, 0) === 50)
check('an empty summary has no invented numbers', (() => { const s = summarize([]); return s.trades === 0 && s.median_return_pct === null && s.mean_return_pct === null })())

console.log('grid')
{
  const s1 = mk(Array.from({ length: 40 }, (_, i) => (i % 8 === 1 ? -2.5 : i % 8 === 4 ? 0.2 : -0.6)))
  const g = runGrid([{ pool: 'deep', dex: 'x', depth_usd: 1e6, series: s1, last_candle_t: s1.at(-1).t }, { pool: 'dead', dex: 'y', depth_usd: 50, series: s1.slice(0, 10), last_candle_t: s1[9].t }], { nowS: s1.at(-1).t })
  check('every grid cell is returned', g.cells.length === GRID_ENTRY.length * GRID_EXIT.length)
  check('nothing is ranked or picked', !('best' in g) && g.cells.every((c) => !('rank' in c)))
  check('each cell reports both halves', g.cells.every((c) => c.first_half && c.second_half))
  check('every trade is in the venue, the deepest pool above the floor', g.venue.pool === 'deep' && g.cells.every((c) => c.trades.every((t) => t.pool === 'deep')))
  check('a pool under the floor is never a venue, and is listed as left out', g.cells.every((c) => !c.trades.some((t) => t.pool === 'dead')) && g.excluded.some((x) => x.pool === 'dead' && x.why === 'under_floor'))
  const mid = [{ pool: 'a', dex: 'x', depth_usd: 300_000, series: s1, last_candle_t: s1.at(-1).t }, { pool: 'b', dex: 'x', depth_usd: 900_000, series: s1, last_candle_t: s1.at(-1).t }]
  check('of two pools above the floor, the deeper is the venue; the other is listed', (() => { const g2 = runGrid(mid, { nowS: s1.at(-1).t }); return g2.venue.pool === 'b' && g2.excluded[0].why === 'not_deepest' })())
  check('only dust pools: no venue, no cells, no numbers', (() => { const g3 = runGrid([{ pool: 'd', dex: 'x', depth_usd: 9_999, series: s1, last_candle_t: s1.at(-1).t }]); return g3.venue === null && g3.cells.length === 0 && g3.window === null })())
  check('pickVenue uses the board floor', pickVenue([{ pool: 'x', depth_usd: MIN_POOL_LIQUIDITY_USD }])?.pool === 'x' && pickVenue([{ pool: 'y', depth_usd: MIN_POOL_LIQUIDITY_USD - 1 }]) === null)
  check('assumptions travel with the result', g.assumptions.fee_pct_per_side > 0 && g.assumptions.size_usd > 0)
  check('no data: empty grid, no window', runGrid([]).window === null)
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const f of failures) console.log(f); process.exit(1) }
