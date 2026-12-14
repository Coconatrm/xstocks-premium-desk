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
console.log(`plain: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
