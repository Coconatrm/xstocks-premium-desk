// apps/solana-premium-desk/lib/coingecko.mjs: the one door to the CoinGecko API for the desk.
//
// Built from 1 Dec 2026 for the CoinGecko x Superteam "Long Tail" hackathon. Every number the desk shows about a
// token or a pool comes through here, and the caller gets back, with the body, which plan answered and when, so the
// page can attribute each number to CoinGecko (price data) or GeckoTerminal (onchain data) next to where it is shown.
//
// Three ways in, chosen from the environment (never printed, never logged; KEY_VARS names the variables read):
//   COINGECKO_API_KEY +COINGECKO_PLAN=pro (default when a key is set)   https://pro-api.coingecko.com/api/v3
//   COINGECKO_API_KEY + COINGECKO_PLAN=demo                               https://api.coingecko.com/api/v3
//   no key                                                                public API, slow and paced: coins from
//                                                                         api.coingecko.com, onchain from GeckoTerminal
// The onchain endpoints keep one shape on all three (JSON:API: data[].attributes / relationships).
//
// Rate: the Analyst plan allows 500 calls a minute; the desk paces itself well below that (PACE_MS) and the keyless
// public API far below (about 5 a minute is what it tolerates). A 429 or a 5xx is retried with backoff, at most
// RETRIES times; any other failure is returned to the caller as an error, never as an empty answer, so a page can say
// "CoinGecko did not answer" instead of showing nothing as if nothing existed.

const PLANS = Object.freeze({
  pro: { coins: 'https://pro-api.coingecko.com/api/v3', onchain: 'https://pro-api.coingecko.com/api/v3/onchain', header: 'x-cg-pro-api-key', paceMs: 150 },
  demo: { coins: 'https://api.coingecko.com/api/v3', onchain: 'https://api.coingecko.com/api/v3/onchain', header: 'x-cg-demo-api-key', paceMs: 2_100 },
  public: { coins: 'https://api.coingecko.com/api/v3', onchain: 'https://api.geckoterminal.com/api/v2', header: null, paceMs: 12_500 },
})
export const RETRIES = 3
const TIMEOUT_MS = 10_000

/** Which plan the environment selects. The key itself stays inside the returned closure. */
// COINGECKO_API_KEY_HACKATHON (the Analyst key issued for the hackathon) wins over COINGECKO_API_KEY.
export const KEY_VARS = Object.freeze(['COINGECKO_API_KEY_HACKATHON', 'COINGECKO_API_KEY'])
export function planFromEnv (env = process.env) {
  const v = KEY_VARS.map((k) => env[k]).find((x) => typeof x === 'string' && x.trim())
  const key = v ? v.trim() : null
  if (!key) return { name: 'public', key: null }
  const name = String(env.COINGECKO_PLAN || 'pro').toLowerCase() === 'demo' ? 'demo' : 'pro'
  return { name, key }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A client. `fetchImpl` and `sleep` are injectable so tests never touch the network.
 * Each call returns { ok: true, body, source, plan, fetched_at, url_path } or { ok: false, status, error, source, plan }.
 * `url_path` is the path without host or key: safe to show as evidence.
 */
export function createClient ({ env = process.env, fetchImpl = fetch, sleepImpl = sleep, now = () => Date.now(), paceMs } = {}) {
  const plan = planFromEnv(env)
  const cfg = PLANS[plan.name]
  const pace = paceMs ?? cfg.paceMs
  let next = 0 // one request at a time per client, `pace` apart
  let chain = Promise.resolve()
  let calls = 0

  async function raw (kind, pathAndQuery, { signal } = {}) {
    const base = kind === 'onchain' ? cfg.onchain : cfg.coins
    const source = kind === 'onchain' ? 'geckoterminal' : 'coingecko'
    const headers = { accept: 'application/json' }
    if (cfg.header && plan.key) headers[cfg.header] = plan.key
    let last = null
    const aborted = () => ({ ok: false, status: 0, error: 'aborted', source, plan: plan.name })
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (signal?.aborted) return aborted()
      const wait = next - now()
      if (wait > 0) {
        await sleepImpl(wait)
        if (signal?.aborted) return aborted()
      }
      next = now() + pace
      calls++
      let r
      try {
        const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS)
        r = await fetchImpl(base + pathAndQuery, { headers, signal: requestSignal })
      } catch (e) {
        if (signal?.aborted) return aborted()
        last = { ok: false, status: 0, error: 'network: ' + String(e && e.message || e).slice(0, 120), source, plan: plan.name }
        if (attempt < RETRIES) {
          if (signal?.aborted) return aborted()
          await sleepImpl(500 * 2 ** attempt)
        }
        continue
      }
      if (r.status === 429 || r.status >= 500) {
        last = { ok: false, status: r.status, error: `coingecko answered ${r.status}`, source, plan: plan.name }
        if (attempt < RETRIES) {
          if (signal?.aborted) return aborted()
          await sleepImpl(1000 * 2 ** attempt)
        }
        continue
      }
      if (!r.ok) return { ok: false, status: r.status, error: `coingecko answered ${r.status}`, source, plan: plan.name }
      let body
      try { body = await r.json() } catch (_) { return { ok: false, status: r.status, error: 'not json', source, plan: plan.name } }
      return { ok: true, body, source, plan: plan.name, fetched_at: new Date(now()).toISOString(), url_path: pathAndQuery }
    }
    return last
  }

  // Serialise: the pacing above assumes one request in flight.
  const get = (kind, p, options) => { const run = chain.then(() => raw(kind, p, options)); chain = run.catch(() => {}); return run }

  return {
    plan: plan.name,
    calls: () => calls,
    coins: (p, options) => get('coins', p, options),
    onchain: (p, options) => get('onchain', p, options),
  }
}

// ---- endpoint helpers (thin: paths and parameters only; the parsing lives with the callers) ----

/** Coins of a CoinGecko category, with their aggregated USD price. One page of 250. */
export const categoryMarkets = (cg, category, page = 1) =>
  cg.coins(`/coins/markets?vs_currency=usd&category=${encodeURIComponent(category)}&per_page=250&page=${page}`)

/** Every coin with its contract address per platform: how a category's coin is joined to its Solana mint. */
export const coinsListWithPlatforms = (cg) => cg.coins('/coins/list?include_platform=true')

/** Pools of one Solana token, deepest first, 20 a page. */
export const tokenPools = (cg, mint, page = 1, options) =>
  cg.onchain(`/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=${page}`, options)

/** Price and basic metadata for one Solana token. */
export const tokenData = (cg, mint, options) =>
  cg.onchain(`/networks/solana/tokens/${encodeURIComponent(mint)}`, options)

/** Security metadata for one Solana token. */
export const tokenInfo = (cg, mint, options) =>
  cg.onchain(`/networks/solana/tokens/${encodeURIComponent(mint)}/info`, options)

/** Search pools on Solana by text (symbol or name): where look-alikes of an official token show up. */
export const searchPools = (cg, query, page = 1) =>
  cg.onchain(`/search/pools?query=${encodeURIComponent(query)}&network=solana&page=${page}`)

/**
 * OHLCV of one pool. timeframe day|hour|minute, aggregate per CoinGecko (hour: 1,4,12), up to 1000 candles ending
 * before `beforeTs` (unix seconds). `token`: 'base' | 'quote' | a mint: which side's price the candles are in.
 */
export const poolOhlcv = (cg, pool, { timeframe = 'hour', aggregate = 1, beforeTs = null, limit = 1000, token = 'base' } = {}) =>
  cg.onchain(`/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}&currency=usd&token=${encodeURIComponent(token)}` +
    (beforeTs ? `&before_timestamp=${Math.floor(beforeTs)}` : ''))

/**
 * The attribution line the page puts next to each kind of number, in the wording of the CoinGecko brand attribution
 * guide (brand.coingecko.com/resources/attribution-guide, read 14.12.2026): "Price data by CoinGecko" linked to
 * www.coingecko.com, "On-chain data provided by GeckoTerminal" linked to www.geckoterminal.com. /en/api is the guide's
 * target for "Powered by CoinGecko API" only.
 */
export const ATTRIBUTION = Object.freeze({
  coingecko: { text: 'Price data by CoinGecko', link_text: 'CoinGecko', href: 'https://www.coingecko.com' },
  geckoterminal: { text: 'On-chain data provided by GeckoTerminal', link_text: 'GeckoTerminal', href: 'https://www.geckoterminal.com' },
})
