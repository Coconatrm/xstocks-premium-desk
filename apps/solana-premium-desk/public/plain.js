// Plain-language pieces of the desk page, kept pure so a test can run them without a browser or a network.
//   errorText(code, retryAfterS)   an API error code -> one sentence a person can act on
//   backtestVerdict(result)        a /api/backtest result -> one sentence over the whole grid
//   pickHeadline(rows)             the board row with the widest premium a trader could act on, or null
//   headlineText(row, quote)       that row and a /api/quote answer -> one sentence, or null without a usable quote
//   headlineParts(row, quote)      the same, as the pieces the headline card lays out
//   closedText(session)            a closed board -> why, and when it prices live again
//   sparkGeometry(points, box)     7 days of [t, premium] -> smooth SVG paths for the board's small chart, or null
//   sparkLabel(geometry)           that chart in one sentence, for a screen reader and the tooltip
//   ladderVerdict(premium, steps)  Jupiter quotes at growing sizes -> how far the gap holds, in one sentence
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
  function headlineParts (row, quote) {
    const p = row?.headline?.premium_pct
    if (!isNum(p) || !row.symbol) return null
    const left = quote?.ok ? quote.premium_after_cost_pct : null
    if (!isNum(left) || !isNum(quote.size_usd) || (quote.side !== 'buy' && quote.side !== 'sell')) return null
    // The gap survives when what is left keeps the sign of the gap: still below the share on a buy, above it on a sell.
    return { symbol: row.symbol, board: pct(p), board_sign: Math.sign(p), side: quote.side, size: '$' + quote.size_usd.toLocaleString('en-US'),
      after: pct(left), after_sign: Math.sign(left), survives: p < 0 ? left < 0 : left > 0 }
  }
  function headlineText (row, quote) {
    const h = headlineParts(row, quote)
    if (!h) return null
    return `Widest gap now: ${h.symbol} at ${h.board} against its share in its pool. A real ${h.size} Jupiter ${h.side} ` +
      (h.survives ? `still prices it at ${h.after}.` : `prices it at ${h.after}: the gap is gone.`)
  }

  // A closed US market: every premium is against a held share price, so there is no live gap to show. Says why and,
  // when the board knows it, when pricing is live again (pre-market opens), in UTC like the rest of the page.
  const WHY = { weekend: 'the weekend', overnight: 'overnight' }
  function closedText (session) {
    if (session?.session !== 'closed') return null
    const reason = String(session.reason || '')
    const why = WHY[reason] || (reason.startsWith('holiday: ') ? reason.slice(9) : 'closed')
    const head = `US market closed (${why}): every premium is against the last share price, so there is no live gap to price.`
    const at = session.next_open_ms
    if (!isNum(at)) return { title: 'US market closed', why, text: head, opens: null }
    const d = new Date(at)
    const opens = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) + ' ' + d.toISOString().slice(11, 16) + ' UTC'
    return { title: 'US market closed', why, text: head + ` Live again ${opens}, when pre-market opens.`, opens }
  }

  // The small chart. Points are the traded hours only, placed one after another: a night or a weekend is not drawn
  // as a gap or a flat line, it is simply not there (the label says "traded hours"). Hours are averaged into at most
  // `maxPoints` steps and joined with a Catmull-Rom curve whose control points are kept inside the box, so the line is
  // smooth and never overshoots the real range. The scale always includes zero, so the dashed zero line is the share.
  function sparkGeometry (points, { w = 112, h = 32, pad = 3, maxPoints = 24 } = {}) {
    const vals = (Array.isArray(points) ? points : []).map((p) => (Array.isArray(p) ? p[1] : null)).filter(isNum)
    if (vals.length < 6) return null
    const n = Math.min(maxPoints, vals.length)
    const ys = []
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * vals.length / n)
      const b = Math.max(a + 1, Math.floor((i + 1) * vals.length / n))
      let s = 0
      for (let k = a; k < b; k++) s += vals[k]
      ys.push(s / (b - a))
    }
    // Hourly prints are noisy; two passes of a 1-2-1 average keep the shape of the week and drop the jitter. The
    // label still reports the raw first, last, lowest and highest hour.
    for (let pass = 0; pass < 2; pass++) {
      const prev = ys.slice()
      for (let i = 0; i < ys.length; i++) ys[i] = (prev[Math.max(0, i - 1)] + 2 * prev[i] + prev[Math.min(ys.length - 1, i + 1)]) / 4
    }
    const min = Math.min(...vals)
    const max = Math.max(...vals)
    let lo = Math.min(Math.min(...ys), 0)
    let hi = Math.max(Math.max(...ys), 0)
    if (hi - lo < 0.4) { const mid = (hi + lo) / 2; lo = mid - 0.2; hi = mid + 0.2 }
    const X = (i) => pad + (i * (w - 2 * pad)) / (n - 1)
    const Y = (v) => pad + ((hi - v) * (h - 2 * pad)) / (hi - lo)
    const clampY = (y) => Math.max(pad, Math.min(h - pad, y))
    const f = (x) => Math.round(x * 100) / 100
    const pts = ys.map((v, i) => [X(i), Y(v)])
    let line = `M${f(pts[0][0])} ${f(pts[0][1])}`
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)]; const p1 = pts[i]; const p2 = pts[i + 1]; const p3 = pts[Math.min(pts.length - 1, i + 2)]
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, clampY(p1[1] + (p2[1] - p0[1]) / 6)]
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, clampY(p2[1] - (p3[1] - p1[1]) / 6)]
      line += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`
    }
    const zeroY = f(Y(0))
    const last = pts[pts.length - 1]
    const area = `${line} L${f(last[0])} ${zeroY} L${f(pts[0][0])} ${zeroY} Z`
    return { w, h, line, area, zeroY, last: [f(last[0]), f(last[1])], from: vals[0], to: vals[vals.length - 1], min, max, hours: vals.length }
  }
  function sparkLabel (g) {
    if (!g) return null
    return `Premium over the last 7 days of traded hours (${g.hours} hours): from ${pct(g.from)} to ${pct(g.to)}, between ${pct(g.min)} and ${pct(g.max)}. The dashed line is the share price.`
  }

  // Jupiter quotes at growing sizes for the side that would capture the gap. The gap "holds" at a size while what is
  // left after the trade keeps the gap's sign. Says the largest size where it holds and the first where it does not.
  function ladderVerdict (premiumPct, steps) {
    const ok = (Array.isArray(steps) ? steps : []).filter((s) => isNum(s?.size) && isNum(s?.left)).sort((a, b) => a.size - b.size)
    if (!isNum(premiumPct) || premiumPct === 0 || !ok.length) return null
    const holds = (s) => (premiumPct < 0 ? s.left < 0 : s.left > 0)
    const money = (x) => '$' + x.toLocaleString('en-US')
    let lastHold = null
    let firstGone = null
    for (const s of ok) { if (holds(s)) { if (!firstGone) lastHold = s } else if (!firstGone) firstGone = s }
    if (!lastHold) return `The gap is gone even at ${money(ok[0].size)}: a real Jupiter trade leaves ${pct(ok[0].left)}.`
    if (!firstGone) return `The gap holds at every size quoted, up to ${money(ok[ok.length - 1].size)}, with ${pct(ok[ok.length - 1].left)} left.`
    return `The gap holds up to ${money(lastHold.size)} (${pct(lastHold.left)} left); at ${money(firstGone.size)} a real Jupiter trade leaves ${pct(firstGone.left)}, so it is gone.`
  }

  root.DeskPlain = Object.freeze({ sparkGeometry, sparkLabel, ladderVerdict, errorText, backtestVerdict, pickHeadline, headlineText, headlineParts, closedText, sideFor })
})(typeof window !== 'undefined' ? window : globalThis)
