// Plain-language pieces of the desk page: error sentences, the backtest's one-line verdict, the headline of the day.
// Synthetic inputs only. No network.
//
// Run: node apps/solana-premium-desk/tests/plain.test.mjs

import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

let passed = 0, failed = 0
const check = (label, cond, detail) => { if (cond) passed++; else { failed++; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')) } }

const src = fs.readFileSync(fileURLToPath(new URL('../public/plain.js', import.meta.url)), 'utf8')
const ctx = {}; vm.createContext(ctx); vm.runInContext(src, ctx)
const P = ctx.DeskPlain

// Error sentences
for (const code of ['rate_limited', 'board_restored', 'board_stale', 'row_flagged', 'busy', 'quote_timeout', 'quote_failed']) {
  const t = P.errorText(code)
  check(`${code} reads as a sentence, not a code`, typeof t === 'string' && !t.includes(code) && /[.]$/.test(t), t)
}
check('rate_limited names the wait it was given', P.errorText('rate_limited', 17.2).includes('18 s'))
check('rate_limited with no wait still says one', /\d+ s/.test(P.errorText('rate_limited')))
check('an unknown code is shown, not swallowed', P.errorText('weird_thing').includes('weird_thing'))

// Backtest verdict
const half = (trades, net, gross) => ({ trades, median_return_pct: net, median_gross_return_pct: gross })
const empty = { trades: 0, median_return_pct: null, median_gross_return_pct: null }
check('no cells: no sentence', P.backtestVerdict({ cells: [] }) === null)
check('nothing fired: says so', /No rule fired/.test(P.backtestVerdict({ cells: [{ first_half: empty, second_half: empty }] })))
const costAte = P.backtestVerdict({ cells: [{ first_half: half(10, -0.7, 0.1), second_half: half(8, -0.8, -0.1) }] })
check('gross positive, net negative: the cost took it', /no rule made money/.test(costAte) && /cost of trading took it/.test(costAte) && /1 of 2/.test(costAte), costAte)
const allNeg = P.backtestVerdict({ cells: [{ first_half: half(10, -0.7, -0.1), second_half: half(8, -0.8, -0.2) }] })
check('negative before and after costs', /before or after costs/.test(allNeg), allNeg)
const oneHalf = P.backtestVerdict({ cells: [{ first_half: half(3, 0.4, 0.9), second_half: half(4, -0.2, 0.3) }] })
check('one good half is not a result', /no rule did in both halves/.test(oneHalf), oneHalf)
const both = P.backtestVerdict({ cells: [{ first_half: half(3, 0.4, 0.9), second_half: half(4, 0.2, 0.3) }, { first_half: half(2, -1, 0), second_half: half(1, -1, 0) }] })
check('a rule good in both halves is counted, with a caution', /1 of 2 rules made money in both halves/.test(both) && /trade counts/.test(both), both)

// Headline
const row = (symbol, p, liq, flags = []) => ({ symbol, mint: symbol + 'mint', headline: { premium_pct: p, liquidity_usd: liq }, flags })
check('no rows: no headline', P.pickHeadline([]) === null && P.pickHeadline(undefined) === null)
const pick = P.pickHeadline([row('A', -0.5, 1e6), row('B', 1.2, 2e5), row('C', -3, 1e4), row('D', 5, 1e6, [{ level: 'red', code: 'market_not_regular' }])])
check('widest gap wins, thin pools and red flags are left out', pick?.symbol === 'B', pick?.symbol)
const noisy = P.pickHeadline([row('A', -0.5, 1e6), row('E', 5.9, 7e4, [{ level: 'amber', code: 'pool_inactive' }]), row('F', 4, 1e6, [{ level: 'amber', code: 'pools_disagree' }])])
check('an inactive pool or pools that disagree are not the headline', noisy?.symbol === 'A', noisy?.symbol)
check('a discount is tested with a buy, a premium with a sell', P.sideFor(row('A', -1, 4e5)) === 'buy' && P.sideFor(row('A', 1, 4e5)) === 'sell')
check('no quote: no headline at all', P.headlineText(row('MCDx', -1.39, 4e5), null) === null)
check('a failed quote: no headline', P.headlineText(row('A', -1, 4e5), { ok: false, error: 'board_restored' }) === null)
check('a missing number: no headline', P.headlineText(row('A', -1, 4e5), { ok: true, side: 'buy', size_usd: 1000, premium_after_cost_pct: null }) === null)
const gone = P.headlineText(row('MCDx', -1.39, 4e5), { ok: true, side: 'buy', size_usd: 1000, premium_after_cost_pct: 0.03 })
check('a gap the trade eats: one sentence', /^Widest gap now: MCDx at −1\.39% against its share in its pool\. A real \$1,000 Jupiter buy prices it at \+0\.03%: the gap is gone\.$/.test(gone), gone)
const kept = P.headlineText(row('X', 0.8, 4e5), { ok: true, side: 'sell', size_usd: 1000, premium_after_cost_pct: 0.4 })
check('a gap that survives the trade', /sell still prices it at \+0\.40%\./.test(kept), kept)
check('no advice words', !/to buy|to sell into|discount to|premium to/.test(gone + kept))
check('a non-JSON answer has a sentence', /could not answer/.test(P.errorText('http_error')))

const parts = P.headlineParts(row('MCDx', -1.39, 4e5), { ok: true, side: 'buy', size_usd: 1000, premium_after_cost_pct: 0.03 })
check('headline parts: the card gets both numbers and the verdict', parts && parts.board === '−1.39%' && parts.after === '+0.03%' && parts.survives === false && parts.size === '$1,000', parts)
check('headline parts: no quote, no card', P.headlineParts(row('A', -1, 4e5), null) === null)
check('closed text: a regular session is not closed', P.closedText({ session: 'regular', reason: 'regular' }) === null && P.closedText(undefined) === null)
const wk = P.closedText({ session: 'closed', reason: 'weekend', next_open_ms: Date.parse('2026-12-21T09:00:00Z') })
check('closed text: weekend says why and when', wk && wk.why === 'the weekend' && wk.opens === 'Mon 09:00 UTC' && wk.text.includes('Live again Mon 09:00 UTC'), wk)
const hol = P.closedText({ session: 'closed', reason: 'holiday: Christmas Day' })
check('closed text: a holiday names it; no open time, no promise', hol && hol.why === 'Christmas Day' && hol.opens === null && !hol.text.includes('Live again'), hol)
const flat = Array.from({ length: 40 }, (_, i) => [i * 3600, -1 + Math.sin(i / 5) * 0.5])
const g = P.sparkGeometry(flat)
check('spark: too few points, no chart', P.sparkGeometry([[0, 1], [1, 2]]) === null && P.sparkGeometry(undefined) === null)
check('spark: a smooth path inside the box, zero line in range', g && /^M[\d.]+ [\d.]+( C[\d. ]+)+$/.test(g.line) && g.zeroY >= 0 && g.zeroY <= g.h && g.last[0] <= g.w, g)
check('spark: control points never leave the box', g && g.line.match(/[\d.]+/g).map(Number).every((v) => v >= 0 && v <= g.w), g?.line)
check('spark: label names first, last and range', /from −1\.00% to/.test(P.sparkLabel(g)) && /traded hours/.test(P.sparkLabel(g)), P.sparkLabel(g))
check('ladder: holds then gone', P.ladderVerdict(-1.2, [{ size: 1000, left: -0.8 }, { size: 10000, left: -0.2 }, { size: 50000, left: 0.4 }]) === 'The gap holds up to $10,000 (−0.20% left); at $50,000 a real Jupiter trade leaves +0.40%, so it is gone.')
check('ladder: gone at the first size', /gone even at \$1,000/.test(P.ladderVerdict(-1, [{ size: 1000, left: 0.1 }])))
check('ladder: holds at every size', /holds at every size quoted, up to \$100,000/.test(P.ladderVerdict(0.9, [{ size: 1000, left: 0.8 }, { size: 100000, left: 0.1 }])))
check('ladder: no premium, no sentence', P.ladderVerdict(null, [{ size: 1000, left: 1 }]) === null)
const appSrc = fs.readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8')
check('page code never assigns dataset as a whole (it is read-only: the headline card crashed on 14.12)', !/dataset\s*:/.test(appSrc) && !/\.dataset\s*=[^=]/.test(appSrc))
{ // Where the obvious reading misleads, counted from a synthetic board.
  const mk = (sym, o) => ({ mint: sym + 'mint', symbol: sym, multiplier: 1, reference: { price: 100 }, headline: { pool: sym + 'p', price_usd: 100, premium_pct: 0 }, flags: [], pools: [], coingecko: { price_usd: 100 }, ...o })
  const split = mk('SPL', { multiplier: 10, headline: { pool: 'SPLp', price_usd: 1010, premium_pct: 1 }, coingecko: { price_usd: 1010 } })
  const thin = mk('THN', { headline: null, flags: [{ code: 'no_deep_pool' }], pools: [{ pool: 'x', liquidity_usd: 5, premium_pct: 900 }, { pool: 'y', liquidity_usd: 2500, premium_pct: 12 }] })
  const dead = mk('DED', { pools: [{ pool: 'DEDp', dollar_pool: true, liquidity_usd: 50000, tx_h24: 9, premium_pct: 0 }, { pool: 'z', dollar_pool: true, liquidity_usd: 90000, tx_h24: 0, premium_pct: 800 }] })
  const plainRow = mk('OK')
  const traps = P.boardTraps({ rows: [split, thin, dead, plainRow] })
  const by = (k) => traps.find((t) => t.key === k)
  check('traps: the multiplier tile counts and shows the split', by('multiplier')?.count === 1 && by('multiplier').detail.includes('+910.00%') && by('multiplier').detail.includes('+1.00%'))
  check('traps: a thin token\'s example skips dust pools', by('no_deep_pool')?.detail.includes('$2,500') && !by('no_deep_pool').detail.includes('$5 '))
  check('traps: a deep pool with no trade in 24 h is its own tile', by('dead_pool')?.count === 1 && by('dead_pool').detail.includes('$90,000'))
  check('traps: nothing claimed without a row', !by('pools_disagree') && !by('issuer') && !by('permanent_delegate') && !by('all_venue'))
  {
    const all = [1, 2].map((n) => ({ mint: 'M' + n, symbol: 'T' + n + 'x', flags: [{ code: 'permanent_delegate', level: 'info', text: 'x' }] }))
    check('traps: a fact every mint shares is not shown as a catch', !P.boardTraps({ rows: all }).some((t) => t.key === 'permanent_delegate'))
    const some = [...all, { mint: 'M3', symbol: 'T3x', flags: [] }]
    check('traps: the delegate tile is shown when it tells mints apart', P.boardTraps({ rows: some }).some((t) => t.key === 'permanent_delegate'))
  }
  check('traps: an empty board gives none', P.boardTraps({ rows: [] }).length === 0 && P.boardTraps(null).length === 0)
  const n = P.naiveReadings(split)
  check('naive: one share vs the multiplier', n.desk === 1 && n.readings.length === 1 && Math.round(n.readings[0].value) === 910)
  const nd = P.naiveReadings(dead)
  check('naive: the furthest pool is named with why', nd.readings.length === 1 && nd.readings[0].why.includes('no trade in 24 h'))
  check('naive: no premium, no table', P.naiveReadings(thin) === null)
  check('naive: a reading within 0.05 points is left out', P.naiveReadings(plainRow).readings.length === 0)
}
console.log(`plain: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
