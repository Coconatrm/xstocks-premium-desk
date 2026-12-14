// apps/solana-premium-desk/lib/history.mjs: the three histories a backtest needs, fetched and shaped for backtest.mjs.
//
//   pool candles   CoinGecko onchain OHLCV, hourly, in USD, for OUR token's side of the pool (token=<mint>), paged
//                  backwards with before_timestamp, 1000 candles a page
//   share bars     Alpaca Market Data v2, hourly bars of the share (ALPACA_API_KEY_ID + ALPACA_API_SECRET_KEY, a free
//                  account). Raw prices, no adjustment: dividends are carried by the token's multiplier, splits too.
//                  The SIP feed is free for history older than 15 minutes; the request ends 16 minutes ago.
//   multipliers    Backed's own update history for the token on Solana (public)
// Without Alpaca keys the backtest is not run and says so; the board does not need them.

import { poolOhlcv } from './coingecko.mjs'

const TIMEOUT_MS = 15_000
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null }

export const alpacaConfigured = (env = process.env) => Boolean(env.ALPACA_API_KEY_ID && env.ALPACA_API_SECRET_KEY)

/** CoinGecko ohlcv_list ([[ts, o, h, l, c, v], ...], newest first) -> candles oldest first. */
export function parseOhlcv (body) {
  const list = body?.data?.attributes?.ohlcv_list
  if (!Array.isArray(list)) return []
  return list.map((r) => ({ t: num(r[0]), o: num(r[1]), h: num(r[2]), l: num(r[3]), c: num(r[4]), v: num(r[5]) }))
    .filter((c) => c.t != null && c.c != null && c.c > 0).sort((a, b) => a.t - b.t)
}

export async function poolCandles (cg, pool, mint, { fromS, toS, maxPages = 4 }) {
  const out = new Map()
  let before = toS
  for (let page = 0; page < maxPages; page++) {
    const r = await poolOhlcv(cg, pool, { timeframe: 'hour', aggregate: 1, beforeTs: before, limit: 1000, token: mint })
    if (!r.ok) return { ok: false, error: r.error, candles: [] }
    const raw = r.body?.data?.attributes?.ohlcv_list
    if (!Array.isArray(raw)) return { ok: false, error: 'candles_unreadable', candles: [] }
    const rawCount = raw.length
    const got = parseOhlcv(r.body)
    for (const c of got) out.set(c.t, c)
    if (rawCount < 1000 || got[0]?.t <= fromS) break
    if (!got.length) return { ok: false, error: 'candles_unreadable', candles: [] }
    before = got[0].t
  }
  const candles = [...out.values()].filter((c) => c.t >= fromS).sort((a, b) => a.t - b.t)
  return { ok: true, candles }
}

/** Alpaca bars -> [{ t (unix s, hour start), c }] */
export function parseAlpacaBars (body) {
  return (Array.isArray(body?.bars) ? body.bars : []).map((b) => ({ t: Math.floor(Date.parse(b.t) / 1000), c: num(b.c) })).filter((b) => Number.isFinite(b.t) && b.c > 0)
}

export async function shareBars (ticker, { fromS, toS, env = process.env, fetchImpl = fetch, nowS = Date.now() / 1000 }) {
  if (!alpacaConfigured(env)) return { ok: false, error: 'alpaca_not_configured', bars: [] }
  const end = Math.min(toS, nowS - 16 * 60)
  const headers = { 'APCA-API-KEY-ID': env.ALPACA_API_KEY_ID, 'APCA-API-SECRET-KEY': env.ALPACA_API_SECRET_KEY, accept: 'application/json' }
  const bars = []
  let token = null
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ timeframe: '1Hour', start: new Date(fromS * 1000).toISOString(), end: new Date(end * 1000).toISOString(), limit: '10000', adjustment: 'raw', feed: 'sip' })
    if (token) q.set('page_token', token)
    let r, j
    try {
      r = await fetchImpl(`https://data.alpaca.markets/v2/stocks/${encodeURIComponent(ticker)}/bars?${q}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!r.ok) return { ok: false, error: `alpaca answered ${r.status}`, bars }
      j = await r.json()
    } catch (_) { return { ok: false, error: 'alpaca_network_error', bars } }
    bars.push(...parseAlpacaBars(j))
    token = j.next_page_token
    if (!token) break
  }
  return { ok: true, bars, feed: 'sip' }
}

/**
 * The last trade of a past session window from Alpaca hourly bars: { price, as_of, source } or null.
 * as_of is the end of the last bar, capped at the window end. Used only when the issuer quotes nothing (closed market).
 */
export async function lastSessionClose (ticker, window, { env = process.env, fetchImpl = fetch, nowS = Date.now() / 1000 } = {}) {
  if (!window?.start_ms || !window?.end_ms) return null
  const r = await shareBars(ticker, { fromS: window.start_ms / 1000, toS: window.end_ms / 1000, env, fetchImpl, nowS })
  if (!r.ok || !r.bars.length) return null
  const last = r.bars.reduce((a, b) => (b.t > a.t ? b : a))
  if (!(last.c > 0)) return null
  return { price: last.c, as_of: Math.min(last.t + 3600, window.end_ms / 1000), source: 'alpaca_last_close' }
}

/** Backed multiplierUpdates -> [{ at_s, multiplier, previous, reason }] */
export function parseMultiplierUpdates (body) {
  return (Array.isArray(body?.nodes) ? body.nodes : []).map((n) => ({ at_s: Math.floor(Date.parse(n.activationDateTime) / 1000), multiplier: num(n.multiplier), previous: num(n.previousMultiplier), reason: n.reason ?? null }))
    .filter((u) => Number.isFinite(u.at_s) && u.multiplier > 0)
}

export async function multiplierUpdates (xsymbol, { fetchImpl = fetch } = {}) {
  const all = []
  for (let page = 0; page < 10; page++) {
    let r, j
    try {
      r = await fetchImpl(`https://api.backed.fi/api/v1/token/${encodeURIComponent(xsymbol)}/multiplierUpdates?network=Solana&page=${page}`, { headers: { accept: 'application/json', 'user-agent': 'solana-premium-desk' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!r.ok) return { ok: false, error: `backed answered ${r.status}`, updates: all }
      j = await r.json()
    } catch (_) { return { ok: false, error: 'backed_network_error', updates: all } }
    all.push(...parseMultiplierUpdates(j))
    if (!j?.page?.hasNextPage) break
  }
  return { ok: true, updates: all }
}
