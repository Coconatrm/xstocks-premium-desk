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
const disc = P.headlineText(row('MCDx', -1.39, 4e5), null)
check('a discount is a buy', disc.side === 'buy' && /−1\.39%/.test(disc.gap) && /discount to buy/.test(disc.gap) && disc.after === null, disc.gap)
const prem = P.headlineText(row('X', 0.8, 4e5), null)
check('a premium is a sell', prem.side === 'sell' && /\+0\.80%/.test(prem.gap))
const kept = P.headlineText(row('MCDx', -1.39, 4e5), { ok: true, size_usd: 1000, premium_after_cost_pct: -0.9 })
check('a gap that survives the trade', /\$1,000 Jupiter buy, −0\.90% is left/.test(kept.after), kept.after)
const gone = P.headlineText(row('MCDx', -0.3, 4e5), { ok: true, size_usd: 1000, premium_after_cost_pct: 0.1 })
check('a gap the trade eats', /it is gone: \+0\.10%/.test(gone.after), gone.after)
check('a failed quote gives no second sentence', P.headlineText(row('A', -1, 4e5), { ok: false, error: 'busy' }).after === null)
check('a missing number gives no sentence', P.headlineText(row('A', -1, 4e5), { ok: true, size_usd: 1000, premium_after_cost_pct: null }).after === null)

console.log(`plain: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
