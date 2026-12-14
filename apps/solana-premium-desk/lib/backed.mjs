// apps/solana-premium-desk/lib/backed.mjs: the issuer's own list of xStocks (Backed Finance), keyed by Solana mint.
//
// This list decides identity: a token is an xStock only if its exact mint is on it. A name or a symbol never does
// (anyone can create a Solana token called "Tesla xStock" in a minute). It also gives the issuer's own trading state:
// halted, which period it is in (market, extended, overnight, closed) and whether it is open now.
//
// Source (public, no key): https://api.backed.fi/api/v2/public/assets, paged 100 a page, `page.hasNextPage`.
// The walk is ALL OR NOTHING: a failed or malformed page refuses the whole list, and the caller keeps its previous
// complete list (marked with its age). A partial list would turn real xStocks into "not on the issuer's list".

const ASSETS_URL = 'https://api.backed.fi/api/v2/public/assets'
export const MAX_PAGES = 40
const TIMEOUT_MS = 10_000

/** One page's nodes -> entries for tokens that have a Solana deployment. */
export function solanaEntries (nodes) {
  const out = []
  for (const a of Array.isArray(nodes) ? nodes : []) {
    const dep = Array.isArray(a?.deployments) ? a.deployments.find((d) => d && d.network === 'Solana' && typeof d.address === 'string') : null
    if (!dep) continue
    const haltFields = [a.isTradingHalted, a.trading?.isTradingHalted].filter((value) => typeof value === 'boolean')
    out.push({
      mint: dep.address,
      symbol: typeof a.symbol === 'string' ? a.symbol : null,
      name: typeof a.name === 'string' ? a.name : null,
      ticker: typeof a.underlyingSymbol === 'string' ? a.underlyingSymbol : (a.underlying?.symbol ?? null),
      exchange_mic: typeof a.underlying?.exchange?.mic === 'string' ? a.underlying.exchange.mic : null,
      halted: haltFields.includes(true) ? true : haltFields.includes(false) ? false : null,
      hours_mode: a.trading?.tradingHoursMode ?? null,
      period: a.trading?.currentPeriod ?? null,
      open_now: typeof a.trading?.openNow === 'boolean' ? a.trading.openNow : null,
      next_change_at: a.trading?.nextChangeAt ?? null,
      coingecko_id: typeof a.coingeckoId === 'string' ? a.coingeckoId : null,
    })
  }
  return out
}

export class BackedRefusal extends Error {}

/** Walk every page. Returns Map mint -> entry, or throws BackedRefusal. */
export async function fetchOfficialList ({ fetchImpl = fetch, maxPages = MAX_PAGES } = {}) {
  const out = new Map()
  for (let page = 0; page < maxPages; page++) {
    let j
    try {
      const r = await fetchImpl(`${ASSETS_URL}?page=${page}`, { headers: { accept: 'application/json', 'user-agent': 'solana-premium-desk' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!r.ok) throw new Error('HTTP ' + r.status)
      j = await r.json()
    } catch (e) { throw new BackedRefusal(`page ${page}: ${String(e && e.message || e).slice(0, 120)}`) }
    if (!Array.isArray(j?.nodes) || typeof j?.page?.hasNextPage !== 'boolean') throw new BackedRefusal(`page ${page}: malformed`)
    for (const e of solanaEntries(j.nodes)) out.set(e.mint, e)
    if (!j.page.hasNextPage) return out
  }
  throw new BackedRefusal(`more than ${maxPages} pages`)
}
