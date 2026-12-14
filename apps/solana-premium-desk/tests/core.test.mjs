// apps/solana-premium-desk/tests/core.test.mjs: the desk's pure parts on synthetic inputs (no network).
//
// Run: node apps/solana-premium-desk/tests/core.test.mjs

import { poolRow, poolRows } from '../lib/pools.mjs'
import { evaluate, premiumPct, multiplierAt, MIN_POOL_LIQUIDITY_USD } from '../lib/premium.mjs'
import { mintFacts } from '../lib/solana-mint.mjs'
import { solanaEntries } from '../lib/backed.mjs'
import { planFromEnv, createClient, RETRIES } from '../lib/coingecko.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const l = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(l); console.log(l)
}
const near = (a, b, eps = 1e-9) => a != null && b != null && Math.abs(a - b) < eps

const MINT = 'TestMint1111111111111111111111111111111111'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const OTHER_STOCK = 'OtherStock11111111111111111111111111111111'
const pool = (addr, base, quote, bp, qp, liq, tx24 = 10, tx1 = 2) => ({
  attributes: { address: addr, name: 'X / Y', base_token_price_usd: String(bp), quote_token_price_usd: String(qp), reserve_in_usd: String(liq), volume_usd: { h24: '1000' }, transactions: { h1: { buys: tx1, sells: 0 }, h24: { buys: tx24, sells: 0 } } },
  relationships: { base_token: { data: { id: 'solana_' + base } }, quote_token: { data: { id: 'solana_' + quote } }, dex: { data: { id: 'raydium-clmm' } } },
})

console.log('pools')
{
  const asBase = poolRow(pool('P1', MINT, USDC, 101, 1, 50_000), MINT)
  check('our token on the base side takes the base price', asBase.price_usd === 101 && asBase.side === 'base')
  const asQuote = poolRow(pool('P2', USDC, MINT, 1, 99, 50_000), MINT)
  check('our token on the quote side takes the quote price', asQuote.price_usd === 99 && asQuote.side === 'quote')
  check('a pool against USDC is a dollar pool', asQuote.dollar_pool && asQuote.other_symbol === 'USDC')
  const vsStock = poolRow(pool('P3', MINT, OTHER_STOCK, 100, 500, 900_000), MINT)
  check('a pool against another stock token is not a dollar pool', vsStock.dollar_pool === false)
  check('a pool without our mint is skipped', poolRow(pool('P4', OTHER_STOCK, USDC, 1, 1, 1), MINT) === null)
  const rows = poolRows({ data: [pool('a', MINT, USDC, 1, 1, 10), pool('b', MINT, USDC, 1, 1, 30), pool('c', MINT, USDC, 1, 1, 20)] }, MINT)
  check('rows come deepest first', rows.map((r) => r.pool).join() === 'b,c,a')
  check('garbage answers give no rows', poolRows(null, MINT).length === 0 && poolRows({ data: 'x' }, MINT).length === 0)
}

console.log('premium arithmetic')
check('at par: 0%', near(premiumPct(100, 100, 1), 0))
check('2% over', near(premiumPct(102, 100, 1), 2, 1e-9))
check('raw basis applies the multiplier: 1.05 shares per token at 105 is par', near(premiumPct(105, 100, 1.05, 'raw'), 0, 1e-9))
check('scaled basis ignores it', near(premiumPct(105, 100, 1.05, 'scaled'), 5, 1e-9))
check('no price, no premium', premiumPct(0, 100, 1) === null && premiumPct(100, null, 1) === null)
check('the announced multiplier takes over at its time', multiplierAt({ multiplier: 1, next_multiplier: 1.01, next_multiplier_at: 100 }, 100) === 1.01)
check('before its time, the current one stands', multiplierAt({ multiplier: 1, next_multiplier: 1.01, next_multiplier_at: 100 }, 99) === 1)
check('no facts: multiplier 1', multiplierAt(null, 0) === 1)

console.log('evaluate')
const NOW = Date.parse('2026-12-08T16:00:00Z') // Tuesday 11:00 New York
const base = {
  token: { mint: MINT, symbol: 'TSTx', ticker: 'TST' },
  issuer: { mint: MINT, halted: false },
  facts: { multiplier: 1, next_multiplier: 1, next_multiplier_at: null, paused: false, permanent_delegate: null },
  pools: [poolRow(pool('deep', MINT, USDC, 101, 1, 2_000_000), MINT), poolRow(pool('shallow', MINT, USDC, 150, 1, 5_000), MINT)],
  reference: { price: 100, as_of: NOW / 1000 - 30, source: 'test' },
  session: { session: 'regular', reason: 'regular' },
  nowMs: NOW,
}
{
  const r = evaluate(base)
  check('headline is the deepest eligible pool', r.headline.pool === 'deep' && near(r.headline.premium_pct, 1, 1e-6))
  check('a clean row has no red or amber flag', r.worst === 'ok', JSON.stringify(r.flags))
  const idleDeep = evaluate({ ...base, pools: [poolRow(pool('idle', MINT, USDC, 98, 1, 2_000_000, 5, 0), MINT), poolRow(pool('live', MINT, USDC, 100.5, 1, 400_000), MINT)] })
  check('a deep pool with no trade in the hour gives way to a shallower one that traded', idleDeep.headline.pool === 'live' && !idleDeep.flags.some((f) => f.code === 'pool_idle'), JSON.stringify(idleDeep.headline))
  const allIdle = evaluate({ ...base, pools: [poolRow(pool('idle', MINT, USDC, 98, 1, 2_000_000, 5, 0), MINT)] })
  check('no deep pool traded in the hour: the deepest, flagged pool_idle', allIdle.headline.pool === 'idle' && allIdle.flags.some((f) => f.code === 'pool_idle' && f.level === 'amber'))
  const dead = evaluate({ ...base, pools: [poolRow(pool('dead', MINT, USDC, 98, 1, 2_000_000, 0, 0), MINT)] })
  check('no trade in 24 h: pool_inactive alone, not also pool_idle', dead.flags.some((f) => f.code === 'pool_inactive') && !dead.flags.some((f) => f.code === 'pool_idle'), JSON.stringify(dead.flags.map((f) => f.code)))
  check('a pool under the liquidity floor never becomes the headline', evaluate({ ...base, pools: [base.pools[1]] }).headline === null)
  check(`under $${MIN_POOL_LIQUIDITY_USD} everywhere: red no_deep_pool`, evaluate({ ...base, pools: [base.pools[1]] }).flags.some((f) => f.code === 'no_deep_pool' && f.level === 'red'))
  check('not on the issuer list: red', evaluate({ ...base, issuer: null }).flags.some((f) => f.code === 'not_on_issuer_list' && f.level === 'red'))
  check('paused mint: red', evaluate({ ...base, facts: { ...base.facts, paused: true } }).worst === 'red')
  check('missing mint facts: red mint_unknown and no headline premium', (() => { const r2 = evaluate({ ...base, facts: null }); return r2.headline.premium_pct === null && r2.flags.some((f) => f.code === 'mint_unknown' && f.level === 'red') })())
  check('unknown issuer halt status: amber', evaluate({ ...base, issuer: { mint: MINT, halted: null } }).flags.some((f) => f.code === 'issuer_status_unknown' && f.level === 'amber'))
  check('weekend: red, and the premium is still shown', (() => { const r2 = evaluate({ ...base, session: { session: 'closed', reason: 'weekend' } }); return r2.worst === 'red' && r2.headline.premium_pct != null })())
  check('after hours: amber', evaluate({ ...base, session: { session: 'post', reason: 'after_hours' } }).worst === 'amber')
  check('reference at 60 minutes during the session: amber', evaluate({ ...base, reference: { ...base.reference, as_of: NOW / 1000 - 3600 } }).flags.some((f) => f.code === 'reference_stale' && f.level === 'amber'))
  check('reference older than 60 minutes during the session: red', evaluate({ ...base, reference: { ...base.reference, as_of: NOW / 1000 - 3601 } }).flags.some((f) => f.code === 'reference_stale' && f.level === 'red'))
  check('no reference: no premium, red', (() => { const r2 = evaluate({ ...base, reference: null }); return r2.headline.premium_pct === null && r2.worst === 'red' })())
  check('pending multiplier change: amber with the date', evaluate({ ...base, facts: { ...base.facts, next_multiplier: 1.02, next_multiplier_at: NOW / 1000 + 86400 } }).flags.some((f) => f.code === 'multiplier_change_pending'))
  const two = [poolRow(pool('a', MINT, USDC, 100, 1, 1_000_000), MINT), poolRow(pool('b', MINT, USDC, 104, 1, 900_000), MINT)]
  check('deep pools 4 points apart: pools_disagree', evaluate({ ...base, pools: two }).flags.some((f) => f.code === 'pools_disagree'))
  { // A deep pool nobody traded in 24 h keeps any price; it must not make the traded pools "disagree" (INTCx, 14.12).
    const dead = { ...poolRow(pool('d', MINT, USDC, 900, 1, 800_000), MINT), tx_h1: 0, tx_h24: 0 }
    const live = { ...poolRow(pool('a', MINT, USDC, 100, 1, 1_000_000), MINT), tx_h1: 5, tx_h24: 50 }
    check('a dead deep pool does not raise pools_disagree', !evaluate({ ...base, pools: [live, dead] }).flags.some((f) => f.code === 'pools_disagree'))
    const live2 = { ...poolRow(pool('b', MINT, USDC, 104, 1, 900_000), MINT), tx_h1: 0, tx_h24: 3 }
    check('a deep pool traded in 24 h still counts', evaluate({ ...base, pools: [live, live2, dead] }).flags.some((f) => f.code === 'pools_disagree'))
  }
  check('a thin headline pool: amber', evaluate({ ...base, pools: [poolRow(pool('t', MINT, USDC, 100, 1, 20_000), MINT)] }).flags.some((f) => f.code === 'thin_pool'))
  check('premium is not computed for a non-dollar pool', evaluate({ ...base, pools: [poolRow(pool('stock', MINT, OTHER_STOCK, 100, 1, 20_000), MINT)] }).pools[0].premium_pct === null)
}

console.log('mint facts')
{
  const v = { owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', data: { parsed: { info: { decimals: 8, supply: '1', extensions: [
    { extension: 'scaledUiAmountConfig', state: { multiplier: '1.0125', newMultiplier: '1.02', newMultiplierEffectiveTimestamp: 1800000000 } },
    { extension: 'pausableConfig', state: { paused: true } },
    { extension: 'permanentDelegate', state: { delegate: 'D' } },
    { extension: 'tokenMetadata', state: { symbol: 'TSTx', name: 'Test xStock' } }] } } } }
  const f = mintFacts(v)
  check('reads the multiplier and the next one', f.multiplier === 1.0125 && f.next_multiplier === 1.02 && f.next_multiplier_at === 1800000000)
  check('reads paused, delegate, metadata', f.paused && f.permanent_delegate === 'D' && f.meta_symbol === 'TSTx' && f.program === 'token-2022')
  check('a plain mint has multiplier 1', mintFacts({ owner: 'x', data: { parsed: { info: { decimals: 6 } } } }).multiplier === 1)
  check('a missing account gives null', mintFacts(null) === null)
}

console.log('issuer list')
{
  const e = solanaEntries([{ symbol: 'TSTx', underlyingSymbol: 'TST', isTradingHalted: false, trading: { tradingHoursMode: 'TwentyFourFive', currentPeriod: 'market', openNow: true }, deployments: [{ network: 'Ethereum', address: '0x1' }, { network: 'Solana', address: MINT }] }, { symbol: 'NOSOL', deployments: [{ network: 'Ethereum', address: '0x2' }] }])
  check('keeps only assets with a Solana deployment, keyed by mint', e.length === 1 && e[0].mint === MINT && e[0].ticker === 'TST' && e[0].open_now === true)
  check('missing issuer halt fields stay null', solanaEntries([{ deployments: [{ network: 'Solana', address: MINT }] }])[0].halted === null)
  check('either true halt field wins over a false field', solanaEntries([{ isTradingHalted: false, trading: { isTradingHalted: true }, deployments: [{ network: 'Solana', address: MINT }] }])[0].halted === true)
  check('at least one false halt field yields false when neither is true', solanaEntries([{ trading: { isTradingHalted: false }, deployments: [{ network: 'Solana', address: MINT }] }])[0].halted === false)
}

console.log('coingecko client')
{
  check('no key: public plan', planFromEnv({}).name === 'public')
  check('a key: pro by default', planFromEnv({ COINGECKO_API_KEY: 'k' }).name === 'pro')
  check('the hackathon key wins over the general one', planFromEnv({ COINGECKO_API_KEY: 'a', COINGECKO_API_KEY_HACKATHON: 'b' }).key === 'b')
  check('a blank hackathon key falls back to the general one', planFromEnv({ COINGECKO_API_KEY: 'a', COINGECKO_API_KEY_HACKATHON: ' ' }).key === 'a')
  check('a key with COINGECKO_PLAN=demo: demo', planFromEnv({ COINGECKO_API_KEY: 'k', COINGECKO_PLAN: 'demo' }).name === 'demo')
  const seen = []
  let n = 0
  const fake = async (url, opts) => { seen.push({ url, headers: opts.headers }); n++; return n === 1 ? { ok: false, status: 429 } : { ok: true, status: 200, json: async () => ({ data: [] }) } }
  const cg = createClient({ env: { COINGECKO_API_KEY: 'secret-k' }, fetchImpl: fake, sleepImpl: async () => {}, paceMs: 0 })
  const r = await cg.onchain('/networks/solana/tokens/X/pools?page=1')
  check('a 429 is retried, then answered', r.ok && n === 2)
  check('pro key goes in the pro header, never in the URL', seen.every((s) => s.headers['x-cg-pro-api-key'] === 'secret-k' && !s.url.includes('secret-k')))
  check('the evidence path carries no host and no key', r.url_path === '/networks/solana/tokens/X/pools?page=1')
  let notFoundCalls = 0
  const cg2 = createClient({ env: {}, fetchImpl: async (u) => { notFoundCalls++; seen.push({ url: u }); return { ok: false, status: 404 } }, sleepImpl: async () => {}, paceMs: 0 })
  const r2 = await cg2.onchain('/x')
  check('keyless onchain goes to GeckoTerminal', seen.at(-1).url.startsWith('https://api.geckoterminal.com/api/v2/x'))
  check('a 404 is final and is not retried', r2.ok === false && r2.status === 404 && notFoundCalls === 1)
  let sleeps = 0
  const cg3 = createClient({ env: {}, fetchImpl: async () => ({ ok: false, status: 500 }), sleepImpl: async () => { sleeps++ }, paceMs: 0 })
  await cg3.onchain('/always-fails')
  check('the final retry does not sleep afterward', sleeps === RETRIES, String(sleeps))

  let queuedCalls = 0, releaseFirst
  const queuedCg = createClient({ env: {}, paceMs: 0, sleepImpl: async () => {}, fetchImpl: async () => {
    queuedCalls++
    if (queuedCalls === 1) await new Promise((resolve) => { releaseFirst = resolve })
    return { ok: true, status: 200, json: async () => ({ data: [] }) }
  } })
  const first = queuedCg.onchain('/first')
  await Promise.resolve()
  const queuedAbort = new AbortController()
  const second = queuedCg.onchain('/second', { signal: queuedAbort.signal })
  queuedAbort.abort()
  releaseFirst()
  await first
  const queuedResult = await second
  check('an aborted queued request returns without fetching', queuedResult.error === 'aborted' && queuedCalls === 1)

  let abortSleeps = 0, abortCalls = 0
  const retryAbort = new AbortController()
  const abortingCg = createClient({ env: {}, paceMs: 0, sleepImpl: async () => { abortSleeps++ }, fetchImpl: async () => {
    abortCalls++
    retryAbort.abort()
    return { ok: false, status: 500 }
  } })
  const abortedRetry = await abortingCg.onchain('/abort-before-retry', { signal: retryAbort.signal })
  check('an abort between CoinGecko retries skips retry and sleep', abortedRetry.error === 'aborted' && abortCalls === 1 && abortSleeps === 0)
}

console.log('universe')
{
  const { joinUniverse } = await import('../lib/desk.mjs')
  const u = joinUniverse(
    [{ id: 'a', symbol: 'ax', name: 'A', current_price: 1, market_cap: 5 }, { id: 'b', symbol: 'bx', market_cap: 9 }, { id: 'evm-only', market_cap: 99 }],
    [{ id: 'a', platforms: { solana: 'MintA' } }, { id: 'b', platforms: { solana: 'MintB', ethereum: '0x1' } }, { id: 'evm-only', platforms: { ethereum: '0x2' } }])
  check('only coins with a Solana mint, largest first', u.map((x) => x.mint).join() === 'MintB,MintA')
  check('garbage gives an empty universe', joinUniverse(null, null).length === 0)
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const f of failures) console.log(f); process.exit(1) }
