// apps/solana-premium-desk/lib/reference.mjs: the share price and the multiplier, as the ISSUER (Backed) gives them.
//
// Sources (public, no key; documented in Backed's own API reference at api.backed.fi/api-docs):
//   GET https://api.backed.fi/api/v1/collateral/quote?symbol=<SHARE TICKER>   {quote, currency, timestamp}
//   GET https://api.backed.fi/api/v1/token/<xSYMBOL>/multiplier?network=Solana {currentMultiplier, newMultiplier, activationDateTime, reason}
// The quote is asked by the SHARE's ticker (TSLA), not the token's (TSLAx). Rate limit seen in the answer headers:
// 1000 a minute; the desk caches a quote for QUOTE_TTL_MS and a multiplier for MULT_TTL_MS.
//
// Rules:
//   - the quote's time is the ISSUER's `timestamp`, never the time we read it;
//   - a missing or non-positive quote is null with a reason, never 0;
//   - in a closed period Backed answers {quote: null}. On a weekend or holiday the desk then carries the last positive
//     quote it saw INSIDE the last session's window (session.mjs lastSessionWindow) and says so (`carried: true`).
//     A quote from outside that window, or a null on a trading day, is no reference at all: an honest gap.
//   - a process started after the session (no carried quote in memory or on disk) may ask `lastClose(ticker, window)`
//     for the last trade inside that same window from a second source (Alpaca bars); it is labelled with its source.
//   - the multiplier is the issuer's currentMultiplier, cross-checked against the mint on chain by the caller; an
//     activated change the issuer has not applied yet is null (`multiplier_change_not_reflected`), never a guess.

import { lastSessionWindow } from './session.mjs'

const QUOTE_URL = 'https://api.backed.fi/api/v1/collateral/quote?symbol='
const MULT_URL = (x) => `https://api.backed.fi/api/v1/token/${encodeURIComponent(x)}/multiplier?network=Solana`
export const QUOTE_TTL_MS = 60e3
export const MULT_TTL_MS = 3600e3
export const FAILURE_TTL_MS = 10e3
const TIMEOUT_MS = 8_000

const pos = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null }

export function parseQuote (body) {
  if (!body || typeof body !== 'object') return { price: null, as_of: null, reason: 'quote_unreadable' }
  if (body.quote == null && body.currency == null && body.timestamp == null) return { price: null, as_of: null, reason: 'no_quote_for_symbol' }
  const price = pos(body.quote)
  const t = Date.parse(body.timestamp || '')
  if (body.quote == null) return { price: null, as_of: null, reason: 'issuer_quote_absent' }
  if (price == null) return { price: null, as_of: null, reason: 'quote_not_positive' }
  if (body.currency !== 'USD') return { price: null, as_of: null, reason: 'quote_not_usd' }
  if (!Number.isFinite(t)) return { price: null, as_of: null, reason: 'quote_time_missing' }
  return { price, as_of: t / 1000, reason: null }
}

export function parseMultiplier (body, nowMs) {
  if (!body || typeof body !== 'object') return { value: null, pending: null, reason: 'multiplier_unreadable' }
  const cur = pos(body.currentMultiplier), next = pos(body.newMultiplier)
  const atRaw = pos(body.activationDateTime)
  const atMs = atRaw == null ? null : (atRaw > 1e12 ? atRaw : atRaw * 1000)
  const pending = next != null && atMs != null ? { value: next, at_ms: atMs, reason: typeof body.reason === 'string' ? body.reason : null } : null
  if (cur == null) return { value: null, pending, reason: 'multiplier_missing' }
  if (pending && atMs <= nowMs && Math.abs(next - cur) > 1e-12) return { value: null, pending, reason: 'multiplier_change_not_reflected' }
  return { value: cur, pending, reason: null }
}

/**
 * Carry rule, pure. `last` is the last positive quote seen for this ticker ({price, as_of}), `fresh` what Backed said
 * now. Returns the reference to use: {price, as_of, carried, source} or {price: null, reason}.
 */
export function chooseReference (fresh, last, nowMs) {
  if (fresh.price != null) return { price: fresh.price, as_of: fresh.as_of, carried: false, source: 'backed_collateral_quote' }
  if (fresh.reason !== 'issuer_quote_absent') return { price: null, reason: fresh.reason }
  const w = lastSessionWindow(nowMs)
  if (!w.start_ms) return { price: null, reason: w.reason }
  if (!last || !(last.as_of * 1000 > w.start_ms && last.as_of * 1000 <= w.end_ms)) return { price: null, reason: 'no_last_session_quote' }
  return { price: last.price, as_of: last.as_of, carried: true, session_date: w.session_date, source: 'backed_collateral_quote' }
}

export function createReference ({ fetchImpl = fetch, now = () => Date.now(), lastClose = null } = {}) {
  const cache = new Map()
  const inflight = new Map()
  const lastSeen = new Map() // ticker -> last positive quote seen (for the weekend carry)
  const getJson = async (url) => {
    const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'solana-premium-desk' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!r.ok) throw new Error('backed answered ' + r.status)
    return r.json()
  }
  const cached = async (key, ttl, load, cacheable) => {
    const c = cache.get(key)
    if (c && now() - c.at < c.ttl) return c.value
    if (inflight.has(key)) return inflight.get(key)
    const flight = Promise.resolve().then(load).then((value) => {
      cache.set(key, { at: now(), ttl: !cacheable || cacheable(value) ? ttl : FAILURE_TTL_MS, value })
      return value
    }).finally(() => inflight.delete(key))
    inflight.set(key, flight)
    return flight
  }
  return {
    lastSeen,
    async share (ticker) {
      return cached('q|' + ticker, QUOTE_TTL_MS, async () => {
        let fresh
        try { fresh = parseQuote(await getJson(QUOTE_URL + encodeURIComponent(ticker))) } catch (e) { fresh = { price: null, reason: 'quote_fetch_failed' } }
        if (fresh.price != null) lastSeen.set(ticker, { price: fresh.price, as_of: fresh.as_of })
        const chosen = chooseReference(fresh, lastSeen.get(ticker), now())
        if (chosen.reason !== 'no_last_session_quote' || typeof lastClose !== 'function') return chosen
        const w = lastSessionWindow(now())
        let close = null
        try { close = await lastClose(ticker, w) } catch (_) { close = null }
        const atMs = close && Number.isFinite(close.as_of) ? close.as_of * 1000 : NaN
        if (!(close?.price > 0) || !(atMs > w.start_ms && atMs <= w.end_ms)) return chosen
        return { price: close.price, as_of: close.as_of, carried: true, session_date: w.session_date, source: close.source || 'last_close' }
      }, (value) => value.reason !== 'quote_fetch_failed')
    },
    async multiplier (xsymbol) {
      return cached('m|' + xsymbol, MULT_TTL_MS, async () => {
        try { return parseMultiplier(await getJson(MULT_URL(xsymbol)), now()) } catch (e) { return { value: null, pending: null, reason: 'multiplier_fetch_failed' } }
      }, (value) => value.reason !== 'multiplier_fetch_failed')
    },
  }
}
