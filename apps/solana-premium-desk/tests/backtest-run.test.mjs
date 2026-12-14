// apps/solana-premium-desk/tests/backtest-run.test.mjs: the backtest pipeline end to end on faked sources (no network):
// CoinGecko pools and candles, Alpaca bars, Backed multiplier history.
//
// Run: node apps/solana-premium-desk/tests/backtest-run.test.mjs

import fs from 'node:fs'
import path from 'node:path'
import { createBacktester } from '../lib/backtest-run.mjs'
import { parseOhlcv, parseAlpacaBars, parseMultiplierUpdates, poolCandles, shareBars, multiplierUpdates } from '../lib/history.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const l = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(l); console.log(l)
}

const MINT = 'Mint1111', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const NOW_S = 1_800_000_000 - (1_800_000_000 % 3600)
const HOURS = 200
const prem = (i) => (i % 20 === 3 ? -2 : i % 20 === 8 ? 0.3 : -0.4)

console.log('parsers')
check('ohlcv: newest-first list becomes oldest-first candles', (() => { const c = parseOhlcv({ data: { attributes: { ohlcv_list: [[200, 1, 1, 1, 2, 0], [100, 1, 1, 1, 1, 0]] } } }); return c[0].t === 100 && c[1].c === 2 })())
check('ohlcv: zero prices dropped, garbage is empty', parseOhlcv({ data: { attributes: { ohlcv_list: [[1, 0, 0, 0, 0, 0]] } } }).length === 0 && parseOhlcv(null).length === 0)
check('alpaca bars: ISO times to unix seconds', parseAlpacaBars({ bars: [{ t: '2026-12-08T15:00:00Z', c: 10 }] })[0].t === Date.parse('2026-12-08T15:00:00Z') / 1000)
check('backed updates: activation ISO to unix seconds', parseMultiplierUpdates({ nodes: [{ multiplier: 1.02, previousMultiplier: 1.01, activationDateTime: '2026-12-01T01:30:00.000Z' }] })[0].at_s === Date.parse('2026-12-01T01:30:00Z') / 1000)

const cg = {
  plan: 'pro',
  coins: async () => ({ ok: false }),
  onchain: async (p) => {
    if (p.includes('/tokens/')) {
      return { ok: true, body: { data: [
        { attributes: { address: 'POOL', base_token_price_usd: '100', quote_token_price_usd: '1', reserve_in_usd: '1000000', transactions: {} }, relationships: { base_token: { data: { id: 'solana_' + MINT } }, quote_token: { data: { id: 'solana_' + USDC } }, dex: { data: { id: 'orca' } } } },
      ] } }
    }
    if (p.includes('/ohlcv/')) {
      const list = []
      for (let i = HOURS - 1; i >= 0; i--) { const t = NOW_S - (HOURS - i) * 3600; list.push([t, 1, 1, 1, 100 * 1.01 * (1 + prem(i) / 100), 1]) }
      return { ok: true, body: { data: { attributes: { ohlcv_list: list } } } }
    }
    return { ok: false, error: 'unexpected ' + p }
  },
}
const calls = []
const fetchImpl = async (url, opts) => {
  calls.push({ url, headers: opts?.headers })
  if (url.includes('data.alpaca.markets')) {
    const bars = []
    for (let i = 0; i < HOURS; i++) bars.push({ t: new Date((NOW_S - (HOURS - i) * 3600) * 1000).toISOString(), c: 100 })
    return { ok: true, json: async () => ({ bars, next_page_token: null }) }
  }
  if (url.includes('multiplierUpdates')) return { ok: true, json: async () => ({ page: { hasNextPage: false }, nodes: [{ multiplier: 1.01, previousMultiplier: 1, activationDateTime: new Date((NOW_S - 400 * 3600) * 1000).toISOString() }] }) }
  return { ok: false, status: 404 }
}

const dir = fs.mkdtempSync(path.join(process.cwd(), 'desk-bt-'))
console.log('pipeline')
{
  const none = createBacktester({ cg, dataDir: dir, env: {}, now: () => NOW_S * 1000, fetchImpl })
  const r0 = await none.run({ mint: MINT, symbol: 'TSTx', ticker: 'TST' })
  check('no Alpaca keys: an explained refusal, no numbers', r0.ok === false && r0.error === 'alpaca_not_configured' && !('cells' in r0))
  const bt = createBacktester({ cg, dataDir: dir, env: { ALPACA_API_KEY_ID: 'kid', ALPACA_API_SECRET_KEY: 'S3CRETVALUE' }, now: () => NOW_S * 1000, fetchImpl })
  const r = await bt.run({ mint: MINT, symbol: 'TSTx', ticker: 'TST' })
  check('runs', r.ok === true, JSON.stringify(r).slice(0, 200))
  check('the multiplier history is applied: premiums sit where they were built', (() => { const c = r.cells.find((x) => x.entry_pct === 1 && x.exit === 'par'); return c && c.first_half.trades + c.second_half.trades > 0 })())
  check('alpaca keys go in headers only', calls.filter((c) => c.url.includes('alpaca')).every((c) => c.headers['APCA-API-KEY-ID'] === 'kid' && !c.url.includes('kid') && !c.url.includes('S3CRETVALUE')))
  check('the share request ends at least 15 minutes ago (free SIP history)', (() => { const u = new URL(calls.find((c) => c.url.includes('alpaca')).url); return Date.parse(u.searchParams.get('end')) <= (NOW_S - 15 * 60) * 1000 })())
  check('sources are named in the result', /CoinGecko/.test(r.sources.pools) && /Alpaca/.test(r.sources.share) && /Backed/.test(r.sources.multiplier))
  const n = calls.length
  await bt.run({ mint: MINT, symbol: 'TSTx', ticker: 'TST' })
  check('a second run within the cache window fetches nothing', calls.length === n)
  check('the cached file holds no key', !fs.readFileSync(path.join(dir, `backtest-${MINT}.json`), 'utf8').includes('S3CRETVALUE'))
}

console.log('history failures and raw paging')
{
  let candlePages = 0
  const raw = Array.from({ length: 1000 }, (_, i) => i === 0 ? [NOW_S - 3600, 1, 1, 1, 100, 1] : [NOW_S - 3600 - i, 0, 0, 0, 0, 0])
  const candleCg = { onchain: async () => ({ ok: true, body: { data: { attributes: { ohlcv_list: candlePages++ === 0 ? raw : [] } } } }) }
  const paged = await poolCandles(candleCg, 'P', MINT, { fromS: NOW_S - 7200, toS: NOW_S, maxPages: 2 })
  check('candle paging stops on raw count, not filtered count', paged.ok && candlePages === 2)

  let failedPage = 0
  const partialCg = { onchain: async () => failedPage++ === 0 ? { ok: true, body: { data: { attributes: { ohlcv_list: raw } } } } : { ok: false, error: 'page_failed' } }
  const partial = await poolCandles(partialCg, 'P', MINT, { fromS: NOW_S - 7200, toS: NOW_S, maxPages: 2 })
  check('a candle page failure after page one fails the whole history', partial.ok === false && partial.error === 'page_failed')

  const malformed = await poolCandles({ onchain: async () => ({ ok: true, body: { data: { attributes: { ohlcv_list: null } } } }) }, 'P', MINT, { fromS: NOW_S - 7200, toS: NOW_S })
  check('a 200 candle answer with a non-array list is unreadable', malformed.ok === false && malformed.error === 'candles_unreadable')

  const netEnv = { ALPACA_API_KEY_ID: 'id', ALPACA_API_SECRET_KEY: 'secret' }
  const barsFailed = await shareBars('TST', { fromS: NOW_S - 3600, toS: NOW_S, nowS: NOW_S, env: netEnv, fetchImpl: async () => { throw new Error('offline') } })
  const multFailed = await multiplierUpdates('TSTx', { fetchImpl: async () => { throw new Error('offline') } })
  check('shareBars returns a failure instead of rejecting on network errors', barsFailed.ok === false && barsFailed.error === 'alpaca_network_error')
  check('multiplierUpdates returns a failure instead of rejecting on network errors', multFailed.ok === false && multFailed.error === 'backed_network_error')
}

console.log('backtest failure caching and paging')
{
  const env = { ALPACA_API_KEY_ID: 'id', ALPACA_API_SECRET_KEY: 'secret' }
  const sourceFetch = async (url) => {
    if (url.includes('data.alpaca.markets')) return { ok: true, json: async () => ({ bars: [], next_page_token: null }) }
    return { ok: true, json: async () => ({ page: { hasNextPage: false }, nodes: [] }) }
  }
  let poolFailures = 0
  const failingPools = { plan: 'pro', onchain: async () => { poolFailures++; return { ok: false, error: 'pool_page_failed' } } }
  const failedBt = createBacktester({ cg: failingPools, dataDir: dir, env, now: () => NOW_S * 1000, fetchImpl: sourceFetch })
  const failedOnce = await failedBt.run({ mint: 'FailedMint', symbol: 'TSTx', ticker: 'TST', multiplier: 1 })
  await failedBt.run({ mint: 'FailedMint', symbol: 'TSTx', ticker: 'TST', multiplier: 1 })
  check('a failed token pool page fails the backtest', failedOnce.ok === false && failedOnce.error === 'pool_page_failed')
  check('failed backtests are not cached', poolFailures === 2 && !fs.existsSync(path.join(dir, 'backtest-FailedMint.json')))

  let tokenPages = 0
  const onePool = { attributes: { address: 'RAWPOOL', base_token_price_usd: '100', quote_token_price_usd: '1', reserve_in_usd: '1000000', transactions: {} }, relationships: { base_token: { data: { id: 'solana_' + MINT } }, quote_token: { data: { id: 'solana_' + USDC } }, dex: { data: { id: 'orca' } } } }
  const rawPagingCg = { plan: 'pro', onchain: async (url) => {
    if (url.includes('/tokens/')) { tokenPages++; return { ok: true, body: { data: tokenPages === 1 ? [onePool, ...Array.from({ length: 19 }, () => ({}))] : [] } } }
    return { ok: true, body: { data: { attributes: { ohlcv_list: [] } } } }
  } }
  const pagingBt = createBacktester({ cg: rawPagingCg, dataDir: dir, env, now: () => NOW_S * 1000, fetchImpl: sourceFetch })
  await pagingBt.run({ mint: 'RawPagingMint', symbol: 'TSTx', ticker: 'TST', multiplier: 1 })
  check('token pool paging uses the raw page row count', tokenPages === 2)

  let candleCalls = 0
  const candleFailureCg = { plan: 'pro', onchain: async (url) => url.includes('/tokens/') ? { ok: true, body: { data: [onePool] } } : (candleCalls++, { ok: false, error: 'candle_failed' }) }
  const candleBt = createBacktester({ cg: candleFailureCg, dataDir: dir, env, now: () => NOW_S * 1000, fetchImpl: sourceFetch })
  const noCandles = await candleBt.run({ mint: MINT, symbol: 'TSTx', ticker: 'TST', multiplier: 1 })
  check('candle failure for every candidate fails the backtest', candleCalls === 1 && noCandles.ok === false && noCandles.error === 'candles_unavailable')

  const unreadableCg = { plan: 'pro', onchain: async (url) => url.includes('/tokens/') ? { ok: true, body: { data: [onePool] } } : { ok: true, body: { data: { attributes: { ohlcv_list: {} } } } } }
  const unreadableBt = createBacktester({ cg: unreadableCg, dataDir: dir, env, now: () => NOW_S * 1000, fetchImpl: sourceFetch })
  const unreadable = await unreadableBt.run({ mint: MINT, symbol: 'TSTx', ticker: 'TST', multiplier: 1 })
  check('the backtest preserves the candles_unreadable failure', unreadable.ok === false && unreadable.error === 'candles_unreadable')

  const noMultFetch = async (url) => url.includes('data.alpaca.markets') ? { ok: true, json: async () => ({ bars: [], next_page_token: null }) } : { ok: false, status: 503 }
  const noMultBt = createBacktester({ cg: rawPagingCg, dataDir: dir, env, now: () => NOW_S * 1000, fetchImpl: noMultFetch })
  const noMult = await noMultBt.run({ mint: 'NoMultiplierMint', symbol: 'TSTx', ticker: 'TST', multiplier: null })
  check('unavailable history and no current multiplier returns no_multiplier', noMult.ok === false && noMult.error === 'no_multiplier')

  const unwritable = createBacktester({ cg, dataDir: path.join(dir, 'missing', 'child'), env, now: () => NOW_S * 1000, fetchImpl })
  const writeFailure = await unwritable.run({ mint: MINT, symbol: 'TSTx', ticker: 'TST', multiplier: 1.01 })
  check('a cache write failure does not fail a complete result', writeFailure.ok === true)
}
fs.rmSync(dir, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const f of failures) console.log(f); process.exit(1) }
