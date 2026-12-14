// apps/solana-premium-desk/tests/reference.test.mjs: the issuer's share quote and multiplier, the weekend carry, and
// the session calendar, on synthetic inputs (no network).
//
// Run: node apps/solana-premium-desk/tests/reference.test.mjs

import { parseQuote, parseMultiplier, chooseReference, createReference } from '../lib/reference.mjs'
import { usEquitySession, lastSessionWindow, issuerDayOf, dayKind } from '../lib/session.mjs'
import { evaluate } from '../lib/premium.mjs'
import { lastSessionClose } from '../lib/history.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const l = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(l); console.log(l)
}
const S = (iso) => Date.parse(iso) / 1000

console.log('quote')
check('a quote with its issuer time', (() => { const q = parseQuote({ quote: 100.5, currency: 'USD', timestamp: '2026-12-08T16:00:00Z' }); return q.price === 100.5 && q.as_of === S('2026-12-08T16:00:00Z') })())
check('closed period body: issuer_quote_absent', parseQuote({ quote: null, currency: 'USD', timestamp: null }).reason === 'issuer_quote_absent')
check('unknown symbol ({}): no_quote_for_symbol', parseQuote({}).reason === 'no_quote_for_symbol')
check('zero is not a price', parseQuote({ quote: 0, currency: 'USD', timestamp: '2026-12-08T16:00:00Z' }).price === null)
check('a quote without time is refused', parseQuote({ quote: 1, currency: 'USD', timestamp: null }).reason === 'quote_time_missing')
check('a non-USD quote is refused', parseQuote({ quote: 1, currency: 'EUR', timestamp: '2026-12-08T16:00:00Z' }).reason === 'quote_not_usd')

console.log('multiplier')
const NOW = Date.parse('2026-12-08T16:00:00Z')
check('current multiplier, nothing scheduled', (() => { const m = parseMultiplier({ currentMultiplier: 1.0075, newMultiplier: 0, activationDateTime: 0 }, NOW); return m.value === 1.0075 && m.pending === null })())
check('a scheduled change in the future: current stands, pending named', (() => { const m = parseMultiplier({ currentMultiplier: 1, newMultiplier: 1.01, activationDateTime: S('2026-12-10T00:00:00Z'), reason: 'Dividend' }, NOW); return m.value === 1 && m.pending.value === 1.01 })())
check('an activated change not applied: null, never a guess', parseMultiplier({ currentMultiplier: 1, newMultiplier: 1.01, activationDateTime: S('2026-12-01T00:00:00Z') }, NOW).reason === 'multiplier_change_not_reflected')
check('missing multiplier is null, never 1', parseMultiplier({}, NOW).value === null)

console.log('calendar')
check('Tuesday 11:00 New York is regular', usEquitySession(NOW).session === 'regular')
check('Saturday is closed: weekend', usEquitySession(Date.parse('2026-12-12T16:00:00Z')).reason === 'weekend')
check('Christmas is a holiday', usEquitySession(Date.parse('2026-12-25T16:00:00Z')).reason.startsWith('holiday'))
check('Christmas Eve 14:00 New York is after hours (early close)', usEquitySession(Date.parse('2026-12-24T19:00:00Z')).session === 'post')
check('past the calendar: unknown', usEquitySession(Date.parse('2028-03-01T16:00:00Z')).session === 'unknown')
check('Friday 21:00 New York belongs to Saturday', issuerDayOf(Date.parse('2026-12-12T02:00:00Z')) === '2026-12-12')
check('dayKind outside the table: null', dayKind('2030-01-02') === null)
{
  const w = lastSessionWindow(Date.parse('2026-12-13T15:00:00Z')) // Sunday
  check('on Sunday the last session is Friday', w.session_date === '2026-12-11')
  check('it runs from Thursday 20:00 to Friday 20:00 New York', w.start_ms === Date.parse('2026-12-11T01:00:00Z') && w.end_ms === Date.parse('2026-12-12T01:05:00Z'))
  const xmas = lastSessionWindow(Date.parse('2026-12-25T15:00:00Z'))
  check('on Christmas the last session is the early close of the 24th', xmas.session_date === '2026-12-24')
  check('on a trading day there is no carry', lastSessionWindow(NOW).reason === 'closed_on_a_trading_day')
}

console.log('carry')
{
  const sunday = Date.parse('2026-12-13T15:00:00Z')
  const absent = { price: null, reason: 'issuer_quote_absent' }
  const friday = { price: 200, as_of: S('2026-12-11T20:59:00Z') }
  const r = chooseReference(absent, friday, sunday)
  check('Sunday: Friday\'s last quote is carried and says so', r.price === 200 && r.carried === true && r.session_date === '2026-12-11')
  check('a quote older than the last session is not carried', chooseReference(absent, { price: 200, as_of: S('2026-12-10T15:00:00Z') }, sunday).reason === 'no_last_session_quote')
  check('nothing seen: no reference', chooseReference(absent, null, sunday).price === null)
  check('null on a trading day: no reference, no carry', chooseReference(absent, friday, Date.parse('2026-12-14T16:00:00Z')).reason === 'closed_on_a_trading_day')
  check('a fresh quote always wins', chooseReference({ price: 201, as_of: S('2026-12-14T16:00:00Z') }, friday, Date.parse('2026-12-14T16:00:01Z')).carried === false)
  check('a failed fetch is no reference, not a carry', chooseReference({ price: null, reason: 'quote_fetch_failed' }, friday, sunday).price === null)
}

console.log('client')
{
  let t = Date.parse('2026-12-11T20:00:00Z') // Friday 15:00 New York
  const answers = [{ quote: 200, currency: 'USD', timestamp: '2026-12-11T20:00:00Z' }, { quote: null, currency: 'USD', timestamp: null }]
  const urls = []
  const fetchImpl = async (u) => { urls.push(u); return { ok: true, json: async () => answers[Math.min(urls.length - 1, 1)] } }
  const ref = createReference({ fetchImpl, now: () => t })
  const a = await ref.share('TST')
  check('asks by the share ticker', urls[0].endsWith('/collateral/quote?symbol=TST') && a.price === 200)
  await ref.share('TST')
  check('a quote is cached for a minute', urls.length === 1)
  t = Date.parse('2026-12-13T15:00:00Z') // Sunday
  const c = await ref.share('TST')
  check('the client carries its own last quote over the weekend', c.carried === true && c.price === 200)
}

console.log('failed load cache')
{
  let at = NOW
  let quoteCalls = 0
  const quoteRef = createReference({ fetchImpl: async () => { quoteCalls++; throw new Error('offline') }, now: () => at })
  await quoteRef.share('FAIL')
  await quoteRef.share('FAIL')
  check('failed share loads are cached for 10 seconds', quoteCalls === 1)
  at += 10_001
  await quoteRef.share('FAIL')
  check('failed share cache expires after 10 seconds', quoteCalls === 2)
  let multiplierCalls = 0
  const multiplierRef = createReference({ fetchImpl: async () => { multiplierCalls++; throw new Error('offline') }, now: () => at })
  await multiplierRef.multiplier('FAILx')
  await multiplierRef.multiplier('FAILx')
  check('failed multiplier loads are cached for 10 seconds', multiplierCalls === 1)
}

console.log('closed market, fresh process: last close from a second source')
{
  const saturday = Date.parse('2026-12-12T15:00:00Z')
  const absentBody = async () => ({ ok: true, json: async () => ({ quote: null, currency: 'USD', timestamp: null }) })
  const env = { ALPACA_API_KEY_ID: 'test-id', ALPACA_API_SECRET_KEY: 'test-secret' }
  const alpacaFetch = async (url) => {
    check('the last-close request asks for the share bars', String(url).includes('/v2/stocks/TSLA/bars'))
    return { ok: true, json: async () => ({ bars: [{ t: '2026-12-11T19:00:00Z', c: 400 }, { t: '2026-12-11T20:00:00Z', c: 401.5 }] }) }
  }
  const ref = createReference({ fetchImpl: absentBody, now: () => saturday, lastClose: (ticker, w) => lastSessionClose(ticker, w, { env, fetchImpl: alpacaFetch, nowS: saturday / 1000 }) })
  const r = await ref.share('TSLA')
  check('Saturday with nothing in memory: the last close is held and labelled', r.price === 401.5 && r.carried === true && r.session_date === '2026-12-11' && r.source === 'alpaca_last_close', JSON.stringify(r))
  const row = evaluate({ token: { mint: 'M', symbol: 'TSLAx', ticker: 'TSLA' }, issuer: { halted: false }, facts: { multiplier: 1, decimals: 8 }, pools: [{ pool: 'P', dex: 'd', dollar_pool: true, price_usd: 405, liquidity_usd: 1e6, tx_h24: 5 }], reference: r, session: usEquitySession(saturday), issuerMultiplier: { value: 1, pending: null }, nowMs: saturday })
  check('a closed market still shows the premium against the held close', row.headline?.premium_pct != null && row.flags.some((f) => f.code === 'reference_carried') && row.flags.some((f) => f.code === 'market_not_regular'), JSON.stringify(row.flags.map((f) => f.code)))
  const keyless = createReference({ fetchImpl: absentBody, now: () => saturday, lastClose: (ticker, w) => lastSessionClose(ticker, w, { env: {}, fetchImpl: async () => { throw new Error('must not call') }, nowS: saturday / 1000 }) })
  check('without an Alpaca key the gap stays honest', (await keyless.share('TSLA')).reason === 'no_last_session_quote')
  const outside = createReference({ fetchImpl: absentBody, now: () => saturday, lastClose: async () => ({ price: 1, as_of: S('2026-12-09T20:00:00Z'), source: 'x' }) })
  check('a close from outside the last session is refused', (await outside.share('TSLA')).reason === 'no_last_session_quote')
}

console.log('in-flight loads')
{
  let calls = 0, release
  const ref = createReference({
    now: () => NOW,
    fetchImpl: async () => {
      calls++
      await new Promise((resolve) => { release = resolve })
      return { ok: true, json: async () => ({ quote: 10, currency: 'USD', timestamp: '2026-12-08T16:00:00Z' }) }
    }
  })
  const first = ref.share('SAME')
  const second = ref.share('SAME')
  await Promise.resolve()
  release()
  const [a, b] = await Promise.all([first, second])
  check('concurrent loads for one ticker share one request', calls === 1 && a.price === 10 && b.price === 10)
}

console.log('evaluate with the issuer multiplier')
{
  const MINT = 'M'
  const pools = [{ pool: 'p', dex: 'd', dollar_pool: true, price_usd: 102.65, liquidity_usd: 1e6, tx_h24: 5 }]
  const base = { token: { mint: MINT, symbol: 'X', ticker: 'X' }, issuer: { halted: false }, facts: { multiplier: 1.0265, paused: false }, pools, reference: { price: 100, as_of: NOW / 1000 }, session: { session: 'regular', reason: 'regular' }, nowMs: NOW }
  const r = evaluate({ ...base, issuerMultiplier: { value: 1.0265, reason: null } })
  check('a 2.65% multiplier is not a 2.65% premium', Math.abs(r.headline.premium_pct) < 0.001, String(r.headline.premium_pct))
  check('no issuer multiplier: no premium, red', (() => { const r2 = evaluate({ ...base, issuerMultiplier: { value: null, reason: 'multiplier_missing' } }); return r2.headline.premium_pct === null && r2.flags.some((f) => f.code === 'no_multiplier') })())
  check('unexplained issuer and chain mismatch: red, no premium', (() => { const r2 = evaluate({ ...base, issuerMultiplier: { value: 1.03, reason: null } }); return r2.multiplier === null && r2.headline.premium_pct === null && r2.flags.some((f) => f.code === 'multiplier_mismatch' && f.level === 'red') })())
  check('an on-chain pending change explaining a mismatch has no premium', (() => { const r2 = evaluate({ ...base, facts: { ...base.facts, next_multiplier: 1.03, next_multiplier_at: NOW / 1000 + 60 }, issuerMultiplier: { value: 1.03, reason: null } }); return r2.multiplier === null && r2.headline.premium_pct === null && r2.flags.some((f) => f.code === 'multiplier_change_pending' && f.level === 'amber') })())
  check('an issuer pending value equal to chain uses the chain multiplier', (() => { const r2 = evaluate({ ...base, issuerMultiplier: { value: 1.03, pending: { value: 1.0265, at_ms: NOW + 60_000 }, reason: null } }); return r2.multiplier === 1.0265 && Math.abs(r2.headline.premium_pct) < 0.001 })())
  check('a carried reference is flagged', evaluate({ ...base, reference: { ...base.reference, carried: true, session_date: '2026-12-11' } }).flags.some((f) => f.code === 'reference_carried'))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const f of failures) console.log(f); process.exit(1) }
