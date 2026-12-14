// Plain-language pieces of the desk page, kept pure so a test can run them without a browser or a network.
//   errorText(code, retryAfterS)   an API error code -> one sentence a person can act on
//   backtestVerdict(result)        a /api/backtest result -> one sentence over the whole grid
//   pickHeadline(rows)             the board row with the widest premium a trader could act on, or null
//   headlineText(row, quote)       that row and a /api/quote answer -> one sentence, or null without a usable quote
// Every number comes from the answer it is given; a missing number gives no sentence, never a guess.
;(function (root) {
  'use strict'

  const pct = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(2) + '%'
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x)

  const ERRORS = {
    http_error: () => 'The server could not answer just now. Try again in a minute.',
    rate_limited: (s) => `Too many requests from your address in the last minute. Try again in ${s || 20} s.`,
    board_restored: () => 'Prices are refreshing after a restart. Try again in a minute.',
    board_stale: () => 'The board is older than it should be and is refreshing. Try again in a minute.',
    row_flagged: () => 'This token has a red flag, so no trade price is quoted. Read the flags above.',
    not_on_board: () => 'This token is not on the board right now.',
    busy: () => 'Jupiter quotes are queued up. Try again in a few seconds.',
    quote_timeout: () => 'Jupiter did not answer in time. Try again.',
    quote_failed: () => 'Jupiter could not quote this trade right now. Try again.',
    board_price_unavailable: () => 'A price this quote needs is missing on the board right now.',
    bad_execution_price: () => 'Jupiter returned a price that cannot be used. Try again.'
  }
  function errorText (code, retryAfterS) {
    const make = ERRORS[code]
    if (make) return make(isNum(retryAfterS) && retryAfterS > 0 ? Math.ceil(retryAfterS) : null)
    return `Not available right now (${typeof code === 'string' && code ? code : 'error'}).`
  }

  // One sentence over the grid. A rule "made money" in a half when that half had trades and its median return after
  // costs is above zero. Trade counts are given so a single lucky trade is not read as a result.
  function backtestVerdict (result) {
    const cells = Array.isArray(result?.cells) ? result.cells : []
    const halves = []
    for (const c of cells) for (const h of [c?.first_half, c?.second_half]) if (h && isNum(h.trades)) halves.push(h)
    if (!halves.length) return null
    const traded = halves.filter((h) => h.trades > 0 && isNum(h.median_return_pct))
    if (!traded.length) return 'No rule fired in this window: the discount never reached an entry level.'
    const net = traded.filter((h) => h.median_return_pct > 0).length
    const gross = traded.filter((h) => isNum(h.median_gross_return_pct) && h.median_gross_return_pct > 0).length
    const both = cells.filter((c) => [c?.first_half, c?.second_half].every((h) => h && h.trades > 0 && isNum(h.median_return_pct) && h.median_return_pct > 0)).length
    if (net === 0) {
      return gross > 0
        ? `After costs, no rule made money in either half. Before costs ${gross} of ${traded.length} did: the cost of trading took it.`
        : `No rule made money in either half, before or after costs (${traded.length} halves with trades).`
    }
    if (both === 0) return `After costs, ${net} of ${traded.length} halves with trades made money, but no rule did in both halves: nothing here holds up.`
    return `After costs, ${both} of ${cells.length} rules made money in both halves. Check the trade counts before reading anything into it.`
  }

  // The widest premium a trader could act on: priced against a live share price (no red flag at all, so a closed
  // market is out too), a pool of at least $50k, a premium on the board, and none of the pool warnings the board
  // already treats as noise (an inactive or thin pool, pools that disagree): their "premium" is a stale price.
  const NOISY = new Set(['thin_pool', 'pool_inactive', 'pool_idle', 'pools_disagree'])
  function pickHeadline (rows) {
    let best = null
    for (const r of Array.isArray(rows) ? rows : []) {
      const p = r?.headline?.premium_pct
      if (!isNum(p) || p === 0) continue
      if ((r.flags || []).some((f) => f?.level === 'red' || NOISY.has(f?.code))) continue
      if (!(isNum(r.headline.liquidity_usd) && r.headline.liquidity_usd >= 50_000)) continue
      if (!best || Math.abs(p) > Math.abs(best.headline.premium_pct)) best = r
    }
    return best
  }
  const sideFor = (row) => (row.headline.premium_pct < 0 ? 'buy' : 'sell')

  // One sentence, written only once a real quote is in: the board's gap alone is a pool print, not a price an order
  // gets (audit 14.12), so it is never shown without what a trade leaves of it. Descriptive, not advice.
  function headlineText (row, quote) {
    const p = row?.headline?.premium_pct
    if (!isNum(p) || !row.symbol) return null
    const left = quote?.ok ? quote.premium_after_cost_pct : null
    if (!isNum(left) || !isNum(quote.size_usd) || (quote.side !== 'buy' && quote.side !== 'sell')) return null
    const size = '$' + quote.size_usd.toLocaleString('en-US')
    // The gap survives when what is left keeps the sign of the gap: still below the share on a buy, above it on a sell.
    const survives = p < 0 ? left < 0 : left > 0
    return `Widest gap now: ${row.symbol} at ${pct(p)} against its share in its pool. A real ${size} Jupiter ${quote.side} ` +
      (survives ? `still prices it at ${pct(left)}.` : `prices it at ${pct(left)}: the gap is gone.`)
  }

  root.DeskPlain = Object.freeze({ errorText, backtestVerdict, pickHeadline, headlineText, sideFor })
})(typeof window !== 'undefined' ? window : globalThis)
