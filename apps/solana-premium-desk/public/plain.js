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
//   boardTraps(board)              where the obvious reading of this board's data would mislead, counted live
//   naiveReadings(row)             one token's premium read the obvious ways, next to the desk's own
// Every number comes from the answer it is given; a missing number gives no sentence, never a guess.
;(function (root) {
  'use strict'

  const pct = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + (Math.abs(x) >= 1000 ? Math.round(Math.abs(x)).toLocaleString('en-US') : Math.abs(x).toFixed(2)) + '%'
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
    bad_execution_price: () => 'Jupiter returned a price that cannot be used. Try again.',
    http_400: () => 'Jupiter would not quote this size: too large for these pools. Try a smaller size.'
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

  const money = (x) => '$' + Math.round(x).toLocaleString('en-US')
  const MULT_EPS = 0.0005
  const DUST_USD = 1000 // a pool under this is dust: its price says nothing, not even as a warning
  const hasFlag = (r, code) => Array.isArray(r?.flags) && r.flags.some((f) => f && f.code === code)
  const flagOf = (r, code) => (Array.isArray(r?.flags) ? r.flags.find((f) => f && f.code === code) : null)
  const priced = (r) => isNum(r?.headline?.premium_pct) && isNum(r?.headline?.price_usd) && isNum(r?.reference?.price) && r.reference.price > 0 && isNum(r?.multiplier) && r.multiplier > 0
  // Premium of a price against the share price times the multiplier, in percent: the desk's own formula.
  const premOf = (price, r, m) => (price / (r.reference.price * m) - 1) * 100
  const worst = (xs, f) => xs.reduce((a, b) => (f(b) > f(a) ? b : a))

  // Every place on this board where the obvious reading of the same data would mislead, each counted from the board
  // it is given and shown on its worst token. A trap no row falls into gives no tile: nothing is claimed without a row.
  function boardTraps (board) {
    const rows = Array.isArray(board?.rows) ? board.rows.filter((r) => r && typeof r.mint === 'string') : []
    const out = []
    const multRows = rows.filter((r) => isNum(r.multiplier) && Math.abs(r.multiplier - 1) > MULT_EPS)
    const multPriced = multRows.filter(priced)
    if (multRows.length && multPriced.length) {
      const w = worst(multPriced, (r) => Math.abs(premOf(r.headline.price_usd, r, 1) - r.headline.premium_pct))
      out.push({ key: 'multiplier', count: multRows.length, mint: w.mint,
        label: multRows.length === 1 ? 'token holds more than one share' : 'tokens hold more than one share',
        detail: `Skip the multiplier and ${w.symbol} reads ${pct(premOf(w.headline.price_usd, w, 1))}, not ${pct(w.headline.premium_pct)}.` })
    }
    const noDeep = rows.filter((r) => hasFlag(r, 'no_deep_pool'))
    const noDeepPools = noDeep.map((r) => ({ r, p: (Array.isArray(r.pools) ? r.pools : []).filter((x) => isNum(x?.premium_pct) && isNum(x?.liquidity_usd) && x.liquidity_usd >= DUST_USD && Math.abs(x.premium_pct) <= 100) })).filter((x) => x.p.length)
    if (noDeep.length) {
      const t = { key: 'no_deep_pool', count: noDeep.length, mint: noDeep[0].mint,
        label: noDeep.length === 1 ? 'token has no pool holding $10,000' : 'tokens have no pool holding $10,000',
        detail: 'A pool that small moves with one trade, so it sets no premium here.' }
      if (noDeepPools.length) {
        const w = worst(noDeepPools, (x) => Math.max(...x.p.map((y) => Math.abs(y.premium_pct))))
        const pool = worst(w.p, (y) => Math.abs(y.premium_pct))
        t.mint = w.r.mint
        t.detail = `${w.r.symbol}'s ${money(pool.liquidity_usd)} pool would read ${pct(pool.premium_pct)}. A pool that small sets no premium here.`
      }
      out.push(t)
    }
    const blend = rows.filter((r) => priced(r) && isNum(r.coingecko?.price_usd) && r.coingecko.price_usd > 0)
      .map((r) => ({ r, cg: premOf(r.coingecko.price_usd, r, r.multiplier) })).filter((x) => Math.abs(x.cg - x.r.headline.premium_pct) > 0.5)
    if (blend.length) {
      const plain = blend.filter((x) => Math.abs(x.cg - x.r.headline.premium_pct) <= 20 && x.r.headline.tx_h1 > 0)
      const w = worst(plain.length ? plain : blend, (x) => Math.abs(x.cg - x.r.headline.premium_pct))
      out.push({ key: 'all_venue', count: blend.length, mint: w.r.mint,
        label: blend.length === 1 ? 'token trades apart from its all-venue price' : 'tokens trade apart from their all-venue price',
        detail: `The all-venue price puts ${w.r.symbol} at ${pct(w.cg)}; its Solana pool trades at ${pct(w.r.headline.premium_pct)}.` })
    }
    const idle = rows.filter((r) => hasFlag(r, 'pool_idle') || hasFlag(r, 'pool_inactive'))
    if (idle.length) {
      out.push({ key: 'idle', count: idle.length, mint: idle[0].mint,
        label: idle.length === 1 ? 'deep pool has not traded in the last hour' : 'deep pools have not traded in the last hour',
        detail: `${idle[0].symbol}'s price is its last trade's, not one you can get now. Shown, and marked.` })
    }
    const dead = []
    for (const r of rows) for (const p of (Array.isArray(r.pools) ? r.pools : [])) {
      if (p && p.dollar_pool && isNum(p.liquidity_usd) && p.liquidity_usd >= 10000 && p.tx_h24 === 0 && isNum(p.premium_pct) && p.pool !== r.headline?.pool) dead.push({ r, p })
    }
    if (dead.length) {
      const w = worst(dead, (x) => Math.abs(x.p.premium_pct))
      out.push({ key: 'dead_pool', count: dead.length, mint: w.r.mint,
        label: dead.length === 1 ? 'pool lists $10,000+ but had no trade in 24 h' : 'pools list $10,000+ but had no trade in 24 h',
        detail: `One ${w.r.symbol} pool, listed with ${money(w.p.liquidity_usd)} reads ${pct(w.p.premium_pct)}. Nobody trades it, so it is never compared.` })
    }
    const disagree = rows.filter((r) => hasFlag(r, 'pools_disagree'))
    if (disagree.length) {
      const m = (r) => { const x = /by ([0-9.]+) points/.exec(flagOf(r, 'pools_disagree').text || ''); return x ? Number(x[1]) : 0 }
      const w = worst(disagree, m)
      out.push({ key: 'pools_disagree', count: disagree.length, mint: w.mint,
        label: disagree.length === 1 ? 'token\'s deep pools disagree' : 'tokens\' deep pools disagree',
        detail: m(w) ? `${w.symbol}'s traded deep pools are ${m(w)} points apart: which pool you read changes the answer.` : 'Which pool you read changes the answer.' })
    }
    const ISSUER = ['not_on_issuer_list', 'multiplier_mismatch', 'multiplier_change_pending', 'mint_paused', 'issuer_halted']
    const issuer = rows.filter((r) => ISSUER.some((c) => hasFlag(r, c)))
    if (issuer.length) {
      const f = ISSUER.map((c) => flagOf(issuer[0], c)).find(Boolean)
      out.push({ key: 'issuer', count: issuer.length, mint: issuer[0].mint,
        label: issuer.length === 1 ? 'token the issuer or the chain warns about' : 'tokens the issuer or the chain warns about',
        detail: `${issuer[0].symbol}: ${f.text}` })
    }
    const delegate = rows.filter((r) => hasFlag(r, 'permanent_delegate'))
    // Said only when it tells tokens apart: when every mint on the board has it, it is a fact about the issuer, not a catch.
    if (delegate.length && delegate.length < rows.length) {
      out.push({ key: 'permanent_delegate', count: delegate.length, mint: delegate[0].mint,
        label: delegate.length === 1 ? 'mint lets the issuer move it from any wallet' : 'mints let the issuer move them from any wallet',
        detail: 'Read on chain (permanent delegate). Expected for a regulated issuer, and worth knowing before you hold one.' })
    }
    const ORDER = ['multiplier', 'dead_pool', 'no_deep_pool', 'all_venue', 'pools_disagree', 'idle', 'issuer', 'permanent_delegate']
    return out.sort((x, y) => ORDER.indexOf(x.key) - ORDER.indexOf(y.key))
  }

  // One token's premium read the obvious ways, next to the desk's own. Each reading uses real data; it is the wrong
  // thing to compare. A reading that lands within 0.05 points of the desk's is left out: it would teach nothing.
  function naiveReadings (r) {
    if (!priced(r)) return null
    const desk = r.headline.premium_pct
    const out = []
    const far = (x) => isNum(x) && Math.abs(x - desk) >= 0.05
    if (Math.abs(r.multiplier - 1) > MULT_EPS) {
      const v = premOf(r.headline.price_usd, r, 1)
      if (far(v)) out.push({ label: 'Pool price against one share', value: v, why: `One ${r.symbol} holds ${Number(r.multiplier.toFixed(4))} shares (dividends or splits), read on chain.` })
    }
    if (isNum(r.coingecko?.price_usd) && r.coingecko.price_usd > 0) {
      const v = premOf(r.coingecko.price_usd, r, r.multiplier)
      if (far(v)) out.push({ label: 'All-venue price', value: v, why: 'A blend of every market the token trades on, not the Solana pool you would trade in.' })
    }
    const pools = (Array.isArray(r.pools) ? r.pools : []).filter((x) => isNum(x?.premium_pct) && isNum(x?.liquidity_usd) && x.pool !== r.headline.pool && x.liquidity_usd >= DUST_USD)
    if (pools.length) {
      const p = worst(pools, (x) => Math.abs(x.premium_pct - desk))
      if (far(p.premium_pct)) {
        const why = [`${money(p.liquidity_usd)} in it`]
        if (p.liquidity_usd < 10000) why.push('too thin to set a premium')
        if (p.tx_h24 === 0) why.push('no trade in 24 h')
        else if (p.tx_h1 === 0) why.push('no trade in the last hour')
        if (p.dollar_pool === false && p.other_symbol) why.push(`priced through ${p.other_symbol}`)
        out.push({ label: 'The pool furthest from the share', value: p.premium_pct, why: why.join(', ') + '.' })
      }
    }
    return { desk, readings: out }
  }

  root.DeskPlain = Object.freeze({ boardTraps, naiveReadings, sparkGeometry, sparkLabel, ladderVerdict, errorText, backtestVerdict, pickHeadline, headlineText, headlineParts, closedText, sideFor })
})(typeof window !== 'undefined' ? window : globalThis)
