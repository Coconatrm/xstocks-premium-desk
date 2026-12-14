// apps/solana-premium-desk/tests/quote.test.mjs: current execution cost with fake dependencies only.
//
// Run: node apps/solana-premium-desk/tests/quote.test.mjs

import { createQuoteService } from '../server.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const line = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(line); console.log(line)
}

const MINT = 'So11111111111111111111111111111111111111112'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const row = {
  mint: MINT,
  symbol: 'TSTx',
  decimals: 9,
  multiplier: 2,
  reference: { price: 45, age_s: 12, carried: true },
  worst: 'ok',
  headline: { price_usd: 100, premium_pct: 10 }
}
const desk = { board: () => ({ refreshed_at: '2027-01-15T07:59:00.000Z', stale: false, rows: [row] }) }
let nowMs = 1_800_000_000_000
let calls = 0
const jupiter = {
  quote: async ({ inputMint, outputMint, amount }) => {
    calls++
    if (inputMint === USDC) {
      return { ok: true, in_amount: amount, out_amount: '9800000000', fetched_at: '2027-01-15T08:00:00.000Z', route: [{ label: 'Buy AMM' }] }
    }
    return { ok: true, in_amount: amount, out_amount: '970000000', fetched_at: '2027-01-15T08:00:01.000Z', route: [{ label: 'Sell AMM' }] }
  }
}
const quote = createQuoteService({ desk, jupiter, now: () => nowMs, sleep: async (ms) => { nowMs += ms } })

console.log('validation')
{
  const missing = await quote({ mint: 'NotOnBoard11111111111111111111111111111111', side: 'buy', sizeUsd: 1000 })
  check('a mint not on the board is 404', missing.status === 404 && missing.body.error === 'not_on_board')
  const before = calls
  const low = await quote({ mint: MINT, side: 'buy', sizeUsd: 0 })
  const high = await quote({ mint: MINT, side: 'buy', sizeUsd: 100001 })
  check('size bounds are enforced without calling Jupiter', low.status === 400 && high.status === 400 && calls === before)
}

console.log('buy and sell math')
{
  const buy = await quote({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  const expectedCost = (1000 / 9.8 / 100 - 1) * 100
  const expectedPremium = (1000 / 9.8 / 90 - 1) * 100
  check('buy returns execution and reference prices', buy.status === 200 && Math.abs(buy.body.exec_price_usd - 1000 / 9.8) < 1e-9 && buy.body.reference_price_usd === 90)
  check('buy computes premium directly from execution and reference prices', Math.abs(buy.body.cost_vs_pool_pct - expectedCost) < 1e-9 && Math.abs(buy.body.premium_after_cost_pct - expectedPremium) < 1e-9)
  check('buy reports route and unsigned source', buy.body.route_labels[0] === 'Buy AMM' && buy.body.source === 'Jupiter quote, nothing signed')
  check('quote reports board and reference context', buy.body.board_refreshed_at === '2027-01-15T07:59:00.000Z' && buy.body.reference_age_s === 12 && buy.body.reference_carried === true && buy.body.worst_flag === 'ok')

  const sell = await quote({ mint: MINT, side: 'sell', sizeUsd: 1000 })
  check('sell sizes token input from the pool price', sell.status === 200 && Math.abs(sell.body.exec_price_usd - 97) < 1e-9)
  check('sell computes premium directly from execution and reference prices', Math.abs(sell.body.cost_vs_pool_pct - 3) < 1e-9 && Math.abs(sell.body.premium_after_cost_pct - (97 / 90 - 1) * 100) < 1e-9)

  const exactDesk = { board: () => ({ rows: [{ ...row, headline: { price_usd: 100, premium_pct: 100 / 90 - 1 } }] }) }
  const exact = createQuoteService({
    desk: exactDesk,
    jupiter: { quote: async () => ({ ok: true, in_amount: '102040000', out_amount: '1000000000', route: [] }) },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  const exactBuy = await exact({ mint: MINT, side: 'buy', sizeUsd: 102.04 })
  check('pool 100, reference 90, and buy execution 102.04 gives 13.378 percent', exactBuy.body.premium_after_cost_pct.toFixed(3) === '13.378')
}

console.log('cache and errors')
{
  const before = calls
  const cached = await quote({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a matching quote is cached within 20 seconds', cached.status === 200 && calls === before)

  nowMs += 20_001
  await quote({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('an expired quote calls Jupiter again', calls === before + 1)

  let cappedCalls = 0
  const capped = createQuoteService({
    desk,
    jupiter: { quote: async ({ amount }) => { cappedCalls++; return { ok: true, in_amount: amount, out_amount: '1000000000', route: [] } } },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  for (let sizeUsd = 1; sizeUsd <= 201; sizeUsd++) await capped({ mint: MINT, side: 'buy', sizeUsd })
  await capped({ mint: MINT, side: 'buy', sizeUsd: 1 })
  check('the quote cache drops its oldest entry above 200', cappedCalls === 202)

  const failing = createQuoteService({
    desk,
    jupiter: { quote: async () => ({ ok: false, error: 'no_route' }) },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  const unavailable = await failing({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a Jupiter error becomes 503 JSON', unavailable.status === 503 && unavailable.body.ok === false && unavailable.body.error === 'no_route')

  const throwing = createQuoteService({
    desk,
    jupiter: { quote: async () => { throw new Error('upstream leaked detail') } },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  const hidden = await throwing({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a thrown exception returns only quote_failed', hidden.status === 503 && hidden.body.error === 'quote_failed' && JSON.stringify(hidden.body).includes('leaked') === false)

  let roundedCalls = 0
  const rounded = createQuoteService({
    desk,
    jupiter: { quote: async ({ amount }) => { roundedCalls++; return { ok: true, in_amount: amount, out_amount: '1000000000', route: [] } } },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  await rounded({ mint: MINT, side: 'buy', sizeUsd: 1000.2 })
  const roundedResult = await rounded({ mint: MINT, side: 'buy', sizeUsd: 1000.4 })
  check('quote size is rounded before the Jupiter call and cache key', roundedCalls === 1 && roundedResult.body.size_usd === 1000 && roundedResult.body.exec_price_usd === 1000)

  let zeroDecimalAmount = null
  const zeroDecimalRow = { ...row, decimals: 0, headline: { ...row.headline, price_usd: 1 } }
  const zeroDecimal = createQuoteService({
    desk: { board: () => ({ stale: false, rows: [zeroDecimalRow] }) },
    jupiter: { quote: async ({ amount }) => { zeroDecimalAmount = amount; return { ok: true, in_amount: amount, out_amount: '970000000', route: [] } } },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  await zeroDecimal({ mint: MINT, side: 'sell', sizeUsd: 1000 })
  check('zero-decimal sell amount keeps trailing integer zeros', zeroDecimalAmount === '1000', String(zeroDecimalAmount))

  const stale = createQuoteService({ desk: { board: () => ({ stale: true, rows: [row] }) }, jupiter, now: () => nowMs })
  const staleResult = await stale({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  const flagged = createQuoteService({ desk: { board: () => ({ stale: false, rows: [{ ...row, worst: 'red' }] }) }, jupiter, now: () => nowMs })
  const flaggedResult = await flagged({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('stale boards refuse quotes', staleResult.status === 409 && staleResult.body.error === 'board_stale')
  check('red rows refuse quotes', flaggedResult.status === 409 && flaggedResult.body.error === 'row_flagged')

  const closedRow = { ...row, worst: 'red', flags: [{ code: 'market_not_regular', level: 'red' }] }
  const closed = createQuoteService({
    desk: { board: () => ({ stale: false, rows: [closedRow] }) },
    jupiter: { quote: async ({ amount }) => ({ ok: true, in_amount: amount, out_amount: '9800000000', route: [] }) },
    now: () => nowMs,
    sleep: async () => {},
    log: () => {}
  })
  const closedResult = await closed({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('market-only red rows return cost without a headline premium', closedResult.status === 200 && closedResult.body.cost_vs_pool_pct != null && closedResult.body.premium_after_cost_pct === null && closedResult.body.reference_price_usd === null && closedResult.body.note === 'market closed: no current share price')
  const closedAndFlagged = createQuoteService({ desk: { board: () => ({ stale: false, rows: [{ ...closedRow, flags: [...closedRow.flags, { code: 'mint_paused', level: 'red' }] }] }) }, jupiter, now: () => nowMs })
  const refusedClosed = await closedAndFlagged({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('another red flag still refuses a closed-market quote', refusedClosed.status === 409 && refusedClosed.body.error === 'row_flagged')
}

console.log('timeout and queue')
{
  let timeoutDelay = null
  const timedOut = createQuoteService({
    desk,
    jupiter: { quote: () => new Promise(() => {}) },
    now: () => nowMs,
    sleep: async () => {},
    setTimer: (callback, ms) => { timeoutDelay = ms; queueMicrotask(callback); return 1 },
    clearTimer: () => {},
    log: () => {}
  })
  const timeout = await timedOut({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a Jupiter quote is raced against a 10 second timeout', timeoutDelay === 10_000 && timeout.status === 503 && timeout.body.error === 'quote_timeout')

  const timers = []
  const crowded = createQuoteService({
    desk,
    jupiter: { quote: () => new Promise(() => {}) },
    now: () => nowMs,
    sleep: async () => {},
    setTimer: (callback) => { timers.push(callback); return timers.length },
    clearTimer: () => {},
    log: () => {}
  })
  const requests = []
  for (let sizeUsd = 1; sizeUsd <= 6; sizeUsd++) requests.push(crowded({ mint: MINT, side: 'buy', sizeUsd }))
  await Promise.resolve()
  await Promise.resolve()
  const busy = await crowded({ mint: MINT, side: 'buy', sizeUsd: 7 })
  check('more than five waiting quotes receive busy', busy.status === 503 && busy.body.error === 'busy')
}

console.log('fresh share price and a young restored board')
{
  const fixedNow = Date.parse('2027-01-15T08:00:00.000Z')
  const liveRow = { ...row, ticker: 'TST', reference: { price: 45, age_s: 240, carried: false } }
  const board = { refreshed_at: '2027-01-15T07:56:00.000Z', stale: false, rows: [liveRow] }
  let shareCalls = 0
  const reference = { async share (ticker) { shareCalls++; return { price: 50, as_of: fixedNow / 1000 - 5, carried: false, ticker } } }
  const withFresh = createQuoteService({ desk: { board: () => board }, jupiter, reference, now: () => fixedNow, sleep: async () => {} })
  const q = await withFresh({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('the quote reads the share price now, not the board\'s', q.status === 200 && shareCalls === 1 && q.body.reference_price_usd === 100 && q.body.reference_age_s === 5 && q.body.reference_read_now === true, JSON.stringify(q.body))
  const carriedRef = { async share () { return { price: 55, as_of: fixedNow / 1000 - 86400, carried: true } } }
  const carried = await createQuoteService({ desk: { board: () => board }, jupiter, reference: carriedRef, now: () => fixedNow, sleep: async () => {} })({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a carried fresh read falls back to the board price and says so', carried.body.reference_price_usd === 90 && carried.body.reference_read_now === false && carried.body.reference_age_s === 240)
  const failingRef = { async share () { throw new Error('down') } }
  const failed = await createQuoteService({ desk: { board: () => board }, jupiter, reference: failingRef, now: () => fixedNow, sleep: async () => {} })({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a failed fresh read falls back to the board price', failed.status === 200 && failed.body.reference_price_usd === 90)

  const restoredAt = (minutes) => ({ ...board, restored: true, refreshed_at: new Date(fixedNow - minutes * 60e3).toISOString() })
  const young = await createQuoteService({ desk: { board: () => restoredAt(3) }, jupiter, now: () => fixedNow, sleep: async () => {} })({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a restored board 3 minutes old is quoted', young.status === 200)
  const old = await createQuoteService({ desk: { board: () => restoredAt(30) }, jupiter, now: () => fixedNow, sleep: async () => {} })({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a restored board 30 minutes old waits for a fresh build', old.status === 409 && old.body.error === 'board_restored')
  const future = await createQuoteService({ desk: { board: () => restoredAt(-5) }, jupiter, now: () => fixedNow, sleep: async () => {} })({ mint: MINT, side: 'buy', sizeUsd: 1000 })
  check('a restored board stamped in the future is refused', future.status === 409)
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const failure of failures) console.log(failure); process.exit(1) }
