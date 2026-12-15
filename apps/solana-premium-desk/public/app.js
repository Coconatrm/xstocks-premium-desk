// The desk's page: reads /api/board and draws it. No framework. Every text from the API is set as textContent.

const $ = (s, el = document) => el.querySelector(s)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const usd = (x, d = 2) => x == null ? 'n/a' : '$' + Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
const depth = (x) => x == null ? 'n/a' : x >= 1e6 ? '$' + (x / 1e6).toFixed(2) + 'M' : x >= 1e3 ? '$' + Math.round(x / 1e3) + 'k' : '$' + Math.round(x)
const pct = (x) => x == null ? 'n/a' : (x > 0 ? '+' : '') + (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : x.toFixed(2)) + '%'
const ago = (s) => s == null ? '' : s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`

let board = null
let quoteAgeTimer = null
let premiumSort = 'reliable'
// Default order: rows whose headline premium a trader could act on come first (no thin or idle pool, pools agree,
// no red flag other than a closed market), then the rest; by absolute premium inside each group.
// Theme control (owner 2026-12-14): light, dark and linen (the calm one). The first visit shows the system's theme; a click
// moves to the next one and is remembered.
const THEMES = ['light', 'dark', 'linen']
const themeButton = document.querySelector('#theme-toggle')
function currentTheme () {
  try { const value = localStorage.getItem('theme'); if (THEMES.includes(value)) return value } catch {}
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
const THEME_ICONS = {
  light: [['circle', { cx: 12, cy: 12, r: 4 }], ['path', { d: 'M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4' }]],
  dark: [['path', { d: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z' }]],
  linen: [['path', { d: 'M5 19c0-8 5-13 14-14-1 9-6 14-14 14z' }], ['path', { d: 'M5 19l7-7' }]]
}
function themeIcon (value) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  for (const [tag, attrs] of THEME_ICONS[value] || []) {
    const part = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, String(v))
    svg.append(part)
  }
  return svg
}
function showTheme (value) {
  const next = THEMES[(THEMES.indexOf(value) + 1) % THEMES.length]
  themeButton.replaceChildren(themeIcon(value))
  themeButton.setAttribute('aria-label', `Theme: ${value}. Switch to ${next}`)
  themeButton.title = `Theme: ${value} (click for ${next})`
}
function applyTheme (value) {
  document.documentElement.dataset.theme = value
  showTheme(value)
  try { localStorage.setItem('theme', value) } catch {}
}
showTheme(currentTheme())
themeButton.addEventListener('click', () => applyTheme(THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length]))

// Every API read goes through this: a non-JSON answer (a CDN error page) becomes an error code the page can word,
// never an exception that ends in "Quote failed." (audit 14.12).
async function getJson (url) {
  try {
    const response = await fetch(url)
    try { return await response.json() } catch (_) { return { ok: false, error: 'http_error', status: response.status } }
  } catch (_) { return { ok: false, error: 'http_error' } }
}

// An attribution line with the provider's name linked, as the CoinGecko attribution guide asks, next to the data.
const CG = ['CoinGecko', 'https://www.coingecko.com']
const GT = ['GeckoTerminal', 'https://www.geckoterminal.com']
function attr (...parts) {
  const box = el('div', 'attr')
  for (const part of parts) {
    if (typeof part === 'string') { box.append(document.createTextNode(part)); continue }
    const a = el('a', null, part[0]); a.href = part[1]; a.target = '_blank'; a.rel = 'noopener'; box.append(a)
  }
  return box
}

const NOISY = new Set(['thin_pool', 'pool_inactive', 'pool_idle', 'pools_disagree'])
const noisy = (r) => r.flags.some((f) => NOISY.has(f.code) || (f.level === 'red' && f.code !== 'market_not_regular'))
const SORT_LABEL = { reliable: 'reliable first', absolute: '|absolute|', high: 'high to low', low: 'low to high' }

const SHORT = {
  not_on_issuer_list: 'not issuer\'s', issuer_halted: 'halted', mint_paused: 'paused', no_reference: 'no share price', no_multiplier: 'no multiplier',
  market_not_regular: 'market', reference_stale: 'old quote', reference_carried: 'held quote', no_deep_pool: 'no deep pool', thin_pool: 'thin',
  pool_inactive: 'no trades 24h', pool_idle: 'idle 1h', pools_disagree: 'pools disagree', multiplier_change_pending: 'multiplier change', multiplier_mismatch: 'multiplier mismatch',
  permanent_delegate: 'issuer delegate', pools_unavailable: 'no pool data', mint_unknown: 'mint unknown', issuer_status_unknown: 'issuer status unknown', issuer_list_stale: 'issuer list stale',
}

function chip (f, row) {
  let text = SHORT[f.code] || f.code
  if (f.code === 'market_not_regular' && row.session) text = row.session.session === 'closed' ? 'market closed' : row.session.session === 'unknown' ? 'session unknown' : row.session.session
  const c = el('span', 'chip ' + f.level, text)
  c.dataset.tip = f.text
  return c
}

function drawSession (b) {
  const s = $('#session')
  if (!b?.session) { s.textContent = ''; return }
  const { session, reason } = b.session
  s.className = 'session ' + (session === 'regular' ? 'ok' : session === 'closed' || session === 'unknown' ? 'red' : 'amber')
  s.textContent = session === 'regular' ? 'US market open: premiums are against a live share price'
    : session === 'closed' ? `US market closed (${reason}): premiums are against a held price`
      : session === 'unknown' ? 'market session unknown for this listing'
        : `US market ${session}: the share price moves on thin volume`
}

function drawBoard () {
  const tbody = $('#board tbody')
  // The board is rebuilt every minute: a keyboard user's place on it survives the rebuild.
  const focusedMint = document.activeElement?.closest?.('#board tbody tr')?.dataset.mint || null
  tbody.replaceChildren()
  if (!board?.rows) { $('#empty').hidden = false; return }
  $('#empty').hidden = true
  $('#stale-banner').hidden = board.stale !== true
  drawSession(board)
  drawTraps(board)
  const hideRed = $('#hide-red').checked, onlyDeep = $('#only-deep').checked
  let hiddenShallow = 0
  let hiddenRed = 0
  const rows = [...board.rows].sort((a, b) => {
    const av = a.headline?.premium_pct
    const bv = b.headline?.premium_pct
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    if (premiumSort === 'reliable' && noisy(a) !== noisy(b)) return noisy(a) ? 1 : -1
    return premiumSort === 'absolute' || premiumSort === 'reliable' ? Math.abs(bv) - Math.abs(av) : premiumSort === 'high' ? bv - av : av - bv
  })
  let shown = 0
  for (const r of rows) {
    // Each filter counts what it hides, so a click that hides nothing says so instead of looking broken.
    if (onlyDeep && !r.headline) { hiddenShallow++; continue }
    if (hideRed && r.flags.some((f) => f.level === 'red' && f.code !== 'market_not_regular')) { hiddenRed++; continue }
    shown++
    const tr = el('tr')
    tr.tabIndex = 0
    tr.dataset.mint = r.mint
    tr.setAttribute('aria-label', `${r.symbol}: open the token's details`)
    const t = el('td'); t.dataset.label = 'Token'; t.append(el('div', 'sym', r.symbol), el('div', 'name', r.name || ''))
    const pp = el('td', 'num', r.headline ? usd(r.headline.price_usd) : 'n/a'); pp.dataset.label = 'Pool price'
    const sh = el('td', 'num'); sh.dataset.label = 'Share x multiplier'
    if (r.reference) {
      sh.append(document.createTextNode(r.multiplier == null ? 'n/a' : usd(r.reference.price * r.multiplier)))
      sh.append(el('span', 'age', `${r.multiplier == null ? 'n/a' : 'x' + r.multiplier.toFixed(4)}, ${r.reference.carried ? 'last close, ' : ''}${r.reference.age_s != null && r.reference.age_s < 60 ? 'share price fresh at refresh' : 'share price ' + (ago(r.reference.age_s) || 'age n/a').replace(' ago', ' old') + ' at refresh'}`))
    } else sh.textContent = 'n/a'
    const pr = el('td', 'num premium-cell'); pr.dataset.label = 'Premium'
    const p = r.headline?.premium_pct
    if (p != null) {
      const bar = el('span', 'premium-bar ' + (p > 0 ? 'pos' : p < 0 ? 'neg' : ''))
      bar.style.setProperty('--bar-size', Math.min(100, Math.abs(p) * 5) + '%')
      pr.append(bar)
    }
    // A closed market alone is not a reason to distrust the number: it is priced against the last close and says so.
    const otherRed = r.flags.some((f) => f.level === 'red' && f.code !== 'market_not_regular')
    const held = !otherRed && r.worst === 'red'
    const span = el('span', 'prem ' + (p > 0 ? 'pos' : p < 0 ? 'neg' : '') + (otherRed ? ' distrust' : held ? ' held' : ''), pct(p))
    if (otherRed) span.title = 'A red flag on this row: read the flags before this number.'
    else if (held) span.title = 'US market closed: this premium is against the last session close.'
    pr.append(span)
    const sp = el('td', 'spark-cell'); sp.dataset.label = '7 days'; drawSpark(sp, r.mint)
    const dp = el('td', 'num', r.headline ? depth(r.headline.liquidity_usd) : 'n/a'); dp.dataset.label = 'Pool depth'
    const rk = el('td', 'risk'); rk.dataset.label = 'Flags'; const chips = el('div', 'chips')
    const flags = r.flags.filter((f) => f.level !== 'info')
    if (!flags.length) { const ok = el('span', 'chip ok', 'clear'); ok.dataset.tip = 'Nothing found that could make this premium wrong.'; chips.append(ok) }
    for (const f of flags.slice(0, 4)) chips.append(chip(f, r))
    if (flags.length > 4) chips.append(el('span', 'chip info', `+${flags.length - 4}`))
    rk.append(chips)
    tr.append(t, pp, sh, pr, sp, dp, rk)
    const open = () => openDetail(r)
    tr.addEventListener('click', open)
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } })
    tbody.append(tr)
  }
  if (focusedMint) [...tbody.rows].find((row) => row.dataset.mint === focusedMint)?.focus({ preventScroll: true })
  const builtAt = new Date(board.refreshed_at)
  const ageS = Math.max(0, Math.round((Date.now() - builtAt.getTime()) / 1000))
  const builtTime = (ageS > 20 * 3600
    ? builtAt.toLocaleString('en-GB', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : builtAt.toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' })) + ' UTC'
  const hid = []
  if (onlyDeep) hid.push(`${hiddenShallow} without a $10k pool hidden`)
  if (hideRed) hid.push(hiddenRed ? `${hiddenRed} with a red flag hidden` : 'no shown row has a red flag')
  $('#meta').textContent = `${shown} of ${board.rows.length} tokens${hid.length ? ' (' + hid.join(', ') + ')' : ''}. Built at ${builtTime}. CoinGecko plan: ${board.plan}.`
  $('#board-age').textContent = board.restored
    ? `Board built at ${builtTime}, ${ago(ageS)} (restored after a restart; refreshing)`
    : `Board: ${ago(ageS)}`
  drawLegend(board.rows)
  drawHeadline(board)
}

// Where the obvious reading of this board's own data would mislead, counted live. Each tile opens its worst token,
// whose detail shows the same premium read the obvious ways next to the desk's.
let trapsKey = null
let trapsOpen = false
// Four tiles keep the board in view on a desktop; on a phone two do.
const TRAPS_SHOWN = window.matchMedia('(max-width: 720px)').matches ? 2 : 4
$('#traps .traps-more').addEventListener('click', () => {
  trapsOpen = true
  for (const t of document.querySelectorAll('#traps .trap')) t.hidden = false
  $('#traps .traps-more').hidden = true
})
function drawTraps (b) {
  const box = $('#traps')
  const traps = window.DeskPlain.boardTraps(b)
  const key = JSON.stringify(traps)
  if (key === trapsKey) return
  trapsKey = key
  const grid = box.querySelector('.traps-grid')
  grid.replaceChildren()
  for (const t of traps) {
    const row = b.rows.find((r) => r.mint === t.mint)
    const tile = el('button', 'trap')
    tile.type = 'button'
    tile.append(el('span', 'trap-count', String(t.count)), el('span', 'trap-label', t.label), el('span', 'trap-detail', t.detail))
    tile.title = t.detail // the detail is clamped to two lines; the full sentence is one hover away
    if (row) tile.addEventListener('click', () => openDetail(row))
    else tile.disabled = true
    if (grid.children.length >= TRAPS_SHOWN && !trapsOpen) tile.hidden = true
    grid.append(tile)
  }
  // The rest are one click away.
  const more = box.querySelector('.traps-more')
  const rest = traps.length - TRAPS_SHOWN
  more.hidden = rest <= 0 || trapsOpen
  more.textContent = `Show ${rest} more`
  box.hidden = traps.length === 0
}

function drawLegend (rows) {
  const legend = $('#flag-legend')
  legend.replaceChildren(el('strong', null, 'Flags:'))
  const flags = new Map()
  for (const row of rows) for (const flag of row.flags || []) if (!flags.has(flag.code)) flags.set(flag.code, flag)
  if (!flags.size) { legend.append(el('span', 'legend-copy', 'clear: no current warning')); return }
  for (const flag of flags.values()) {
    const item = el('span', 'legend-item')
    item.append(chip(flag, {}), el('span', 'legend-copy', flag.text))
    legend.append(item)
  }
}

// The row the panel was opened from, so closing it hands focus back there and not to a hidden button.
let detailOpener = null
function openDetail (r) {
  if (!$('#detail').contains(document.activeElement)) detailOpener = document.activeElement
  if (quoteAgeTimer) { clearInterval(quoteAgeTimer); quoteAgeTimer = null }
  const body = $('#detail-body')
  body.replaceChildren()
  body.append(el('h2', null, `${r.symbol} ${r.name ? '(' + r.name + ')' : ''}`))
  body.append(el('div', 'muted', r.mint))

  body.append(el('h3', null, 'Flags'))
  if (!r.flags.length) body.append(el('div', 'flag info', 'No flag on this token right now.'))
  for (const f of r.flags) body.append(el('div', 'flag ' + f.level, f.text))

  body.append(el('h3', null, 'Numbers'))
  const kv = el('dl', 'kv')
  const add = (k, v) => kv.append(el('dt', null, k), el('dd', null, v))
  add('Premium (active pool)', pct(r.headline?.premium_pct))
  add(r.reference?.source === 'alpaca_last_close' ? 'Share price (last close)' : 'Share price (issuer)', r.reference ? `${usd(r.reference.price)}${r.reference.carried ? (r.reference.source === 'alpaca_last_close' ? ' (last close of the last session, Alpaca)' : ' (held from the last session)') : ''}, ${ago(r.reference.age_s)}` : `none (${r.reference_reason || 'n/a'})`)
  add('Multiplier', r.multiplier != null ? Number(r.multiplier.toFixed(6)).toString() : 'none')
  add('CoinGecko price (all venues)', r.coingecko?.price_usd != null ? usd(r.coingecko.price_usd) : 'n/a')
  add('Issuer trading period', r.issuer_state ? `${r.issuer_state.period}${r.issuer_state.open_now ? ', open' : ', closed'}` : 'not on the issuer\'s list')
  body.append(kv)
  body.append(attr('Price data by ', CG, '. Share quote and multiplier from Backed.'))

  // The same premium read the obvious ways: real data, the wrong thing to compare. Shown only where it differs.
  const naive = window.DeskPlain.naiveReadings(r)
  if (naive && naive.readings.length) {
    body.append(el('h3', null, 'The obvious reading, and why it is off'))
    const t = el('table', 'naive')
    const head = el('tr')
    head.append(el('th', null, 'Reading'), el('th', 'num', 'Premium'), el('th', null, 'Why it misleads'))
    const own = el('tr', 'naive-desk')
    own.append(el('td', null, 'This desk: active deep pool vs share x multiplier'), el('td', 'num', pct(naive.desk)), el('td', null, 'The pool\'s own last price against what the token is worth. Cost to trade now below is what an order gets.'))
    const tb = el('tbody')
    tb.append(own)
    for (const x of naive.readings) {
      const tr = el('tr')
      tr.append(el('td', null, x.label), el('td', 'num', pct(x.value)), el('td', null, x.why))
      tb.append(tr)
    }
    const th = el('thead'); th.append(head)
    t.append(th, tb)
    body.append(t)
  }

  body.append(el('h3', null, 'Cost to trade now'))
  const quoteBox = el('div', 'quote-box')
  const quoteControls = el('div', 'quote-controls')
  const quoteOut = el('div', 'muted', 'Choose a size and side for a current Jupiter quote.')
  let quoteSize = 1000
  let quoteSide = 'buy'
  const sizeButtons = [1000, 10000].map((size) => {
    const button = el('button', 'btn quote-choice', '$' + size.toLocaleString('en-US'))
    button.dataset.value = String(size)
    button.addEventListener('click', () => { quoteSize = size; updateChoices(); loadQuote() })
    return button
  })
  const sideButtons = ['buy', 'sell'].map((side) => {
    const button = el('button', 'btn quote-choice', side[0].toUpperCase() + side.slice(1))
    button.dataset.value = side
    button.addEventListener('click', () => { quoteSide = side; updateChoices(); loadQuote() })
    return button
  })
  function updateChoices () {
    for (const button of sizeButtons) button.setAttribute('aria-pressed', String(Number(button.dataset.value) === quoteSize))
    for (const button of sideButtons) button.setAttribute('aria-pressed', String(button.dataset.value === quoteSide))
  }
  async function loadQuote () {
    for (const button of [...sizeButtons, ...sideButtons]) button.disabled = true
    quoteOut.textContent = 'Getting a Jupiter quote...'
    try {
      const params = new URLSearchParams({ mint: r.mint, side: quoteSide, size_usd: String(quoteSize) })
      const j = await getJson('/api/quote?' + params)
      quoteOut.replaceChildren()
      if (!j.ok) { quoteOut.append(el('div', 'flag amber', window.DeskPlain.errorText(j.error, j.retry_after_s))); return }
      const values = el('dl', 'kv')
      const addQuote = (key, value) => values.append(el('dt', null, key), el('dd', null, value))
      addQuote('Jupiter price', usd(j.exec_price_usd, 4))
      addQuote('Cost versus pool', pct(j.cost_vs_pool_pct))
      addQuote('Premium or discount left', pct(j.premium_after_cost_pct))
      if (j.note) quoteOut.append(el('div', 'flag amber', j.note))
      if (j.route_labels?.length) addQuote('Route', j.route_labels.join(', '))
      addQuote('Board refreshed', j.board_refreshed_at ? `${ago(Math.max(0, Math.round((Date.now() - Date.parse(j.board_refreshed_at)) / 1000)))} (${new Date(j.board_refreshed_at).toISOString().slice(0, 19).replace('T', ' ')} UTC)` : 'n/a')
      addQuote('Reference', `${j.reference_age_s == null ? 'age n/a' : ago(j.reference_age_s)}${j.reference_carried ? ', carried from the last session' : ''}`)
      addQuote('Worst flag', j.worst_flag || 'n/a')
      values.lastElementChild.className = 'flag-word ' + ({ ok: 'is-ok', red: 'is-red', amber: 'is-amber' }[j.worst_flag] || '')
      quoteOut.append(values)
      quoteOut.append(el('div', 'attr', 'Jupiter quote, nothing is signed or sent'))
      const fetched = Date.parse(j.fetched_at)
      const ageLine = el('div', 'attr')
      quoteOut.append(ageLine)
      const updateAge = () => {
        const ageS = Number.isFinite(fetched) ? Math.max(0, Math.round((Date.now() - fetched) / 1000)) : null
        ageLine.textContent = `Quote age: ${ageS == null ? 'n/a' : ago(ageS)}`
        const stale = ageS != null && ageS > 30
        quoteBox.classList.toggle('stale', stale)
        if (stale) ageLine.textContent += ' - stale'
      }
      updateAge()
      if (quoteAgeTimer) clearInterval(quoteAgeTimer)
      quoteAgeTimer = setInterval(updateAge, 1000)
    } catch (_) {
      quoteOut.textContent = 'Quote failed.'
    } finally {
      for (const button of [...sizeButtons, ...sideButtons]) button.disabled = false
    }
  }
  quoteControls.append(...sizeButtons, ...sideButtons)
  quoteBox.append(quoteControls, quoteOut)
  body.append(quoteBox)

  // How far the gap holds: the same Jupiter quote at growing sizes, for the side that would capture it. On a click,
  // not on open: four quotes spend the page's quote allowance, and most readers only look at one size.
  body.append(el('h3', null, 'How far the gap holds'))
  const ladderSide = r.headline?.premium_pct != null ? window.DeskPlain.sideFor(r) : 'buy'
  const ladderOut = el('div', 'muted', `Four real Jupiter ${ladderSide} quotes, $1,000 to $100,000: the size where the gap is gone is the answer.`)
  const ladderBtn = el('button', 'btn', 'Quote 4 sizes')
  ladderBtn.addEventListener('click', async () => {
    ladderBtn.disabled = true
    const sizes = [1000, 5000, 10000, 50000]
    const steps = []
    const table = el('table', 'mini ladder')
    const head = el('thead'); const htr = el('tr')
    for (const x of ['Size', 'Jupiter price', 'Cost versus pool', 'Left after the trade']) htr.append(el('th', x === 'Size' ? '' : 'num', x))
    head.append(htr); table.append(head)
    const tb = el('tbody'); table.append(tb)
    const verdict = el('p', 'bt-verdict')
    ladderOut.replaceChildren(verdict, table)
    verdict.textContent = 'Getting Jupiter quotes...'
    try {
      for (const size of sizes) {
        const j = await getJson('/api/quote?' + new URLSearchParams({ mint: r.mint, side: ladderSide, size_usd: String(size) }))
        const tr = el('tr')
        tr.append(el('td', null, '$' + size.toLocaleString('en-US')))
        if (j.ok) {
          steps.push({ size, left: j.premium_after_cost_pct })
          tr.append(el('td', 'num', usd(j.exec_price_usd, 4)), el('td', 'num', pct(j.cost_vs_pool_pct)), el('td', 'num', pct(j.premium_after_cost_pct)))
        } else {
          const c = el('td', 'num', window.DeskPlain.errorText(j.error, j.retry_after_s)); c.colSpan = 3; tr.append(c)
        }
        tb.append(tr)
      }
      verdict.textContent = window.DeskPlain.ladderVerdict(r.headline?.premium_pct, steps) || 'No gap on the board to measure against.'
      ladderOut.append(el('div', 'attr', `Jupiter ${ladderSide} quotes, nothing is signed or sent.`))
    } catch (_) { verdict.textContent = 'Quotes failed.' } finally { ladderBtn.disabled = false }
  })
  body.append(ladderBtn, ladderOut)
  updateChoices()
  loadQuote()

  body.append(el('h3', null, 'Pools'))
  const t = el('table', 'mini')
  t.append((() => { const h = el('thead'); const tr = el('tr'); for (const x of ['Pool', 'Against', 'Price', 'Premium', 'Depth', 'Trades 24h']) tr.append(el('th', x === 'Pool' || x === 'Against' ? '' : 'num', x)); h.append(tr); return h })())
  const tb = el('tbody')
  for (const p of r.pools.slice(0, 12)) {
    const tr = el('tr')
    const a = el('a', null, p.dex || 'pool'); a.href = `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(p.pool)}`; a.target = '_blank'; a.rel = 'noopener'
    const c0 = el('td'); c0.append(a)
    tr.append(c0, el('td', null, p.other_symbol || 'other token'), el('td', 'num', usd(p.price_usd)), el('td', 'num', p.dollar_pool ? pct(p.premium_pct) : 'n/a'), el('td', 'num', depth(p.liquidity_usd)), el('td', 'num', p.tx_h24 ?? 'n/a'))
    tb.append(tr)
  }
  t.append(tb)
  body.append(t)
  body.append(attr('On-chain data provided by ', GT, '. Only pools against a dollar stable or SOL with $10k or more count toward the premium.'))

  body.append(el('h3', null, 'Look-alikes'))
  const out = el('div', 'muted', 'Tokens on Solana trading under this symbol with another mint.')
  const btn = el('button', 'btn', `Search pools for ${r.symbol}`)
  btn.addEventListener('click', async () => {
    btn.disabled = true; out.textContent = 'Searching CoinGecko onchain pools...'
    try {
      const j = await getJson('/api/lookalikes?symbol=' + encodeURIComponent(r.symbol))
      if (!j.ok) { out.textContent = j.error === 'rate_limited' ? window.DeskPlain.errorText(j.error, j.retry_after_s) : 'CoinGecko did not answer: ' + (j.error || 'error'); return }
      out.replaceChildren()
      if (!j.lookalikes.length) out.append(el('div', 'flag info', 'No other mint found trading under this symbol in the pools CoinGecko returned.'))
      for (const x of j.lookalikes) out.append(el('div', 'flag amber', `${x.mint}: ${x.pools} pool(s), ${depth(x.liquidity_usd)}. Not an xStock: not on the issuer's list, possibly another issuer's product.`))
      out.append(attr('Source: ', GT, ' pool search; identity from the issuer\'s list.'))
    } catch (_) { out.textContent = 'Search failed.' } finally { btn.disabled = false }
  })
  body.append(btn, out)

  body.append(el('h3', null, 'Backtest: buy at a discount, exit when it closes'))
  const bout = el('div', 'muted', 'The history window is split into two halves and both are shown. Nothing is fitted or picked. The venue is the deepest dollar pool above the floor; pools under the floor are named as left out. Costs are assumptions: a fee per side and an impact model. Cost to trade now shows the real cost today.')
  const bbtn = el('button', 'btn', 'Run on history')
  bbtn.addEventListener('click', async () => {
    bbtn.disabled = true; bout.textContent = 'Fetching pool candles from CoinGecko and share bars from Alpaca...'
    try {
      const j = await getJson('/api/backtest?mint=' + encodeURIComponent(r.mint))
      bout.replaceChildren()
      if (!j.ok) { bout.append(el('div', 'flag amber', j.note || window.DeskPlain.errorText(j.error, j.retry_after_s))); return }
      drawBacktest(bout, j)
    } catch (_) { bout.textContent = 'Backtest failed.' } finally { bbtn.disabled = false }
  })
  body.append(bbtn, bout)
  $('#detail').hidden = false
  // Focus moves into the panel so a keyboard or screen reader user lands on it; Escape returns it to the row.
  $('#detail .close').focus()
}

function drawBacktest (box, j) {
  const verdict = window.DeskPlain.backtestVerdict(j)
  if (verdict) box.append(el('p', 'bt-verdict', verdict))
  const nyTime = (s) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s * 1000))
  box.append(el('div', 'attr', `Window ${nyTime(j.window.from)} to ${nyTime(j.window.to)}, split at ${nyTime(j.window.split_at)} (America/New_York). Order $${j.assumptions.size_usd}, pool fee ${j.assumptions.fee_pct_per_side}% a side (assumed), price impact ${j.assumptions.impact}. Max hold ${j.assumptions.max_hold_h} h. Fills one hour after each signal.`))
  const t = el('table', 'mini')
  const h = el('tr')
  for (const x of ['Enter at', 'Exit at', 'Half', 'Trades', 'Median before costs', 'Median return', 'Worst', 'Median premium closed', 'Pool died']) h.append(el('th', x.startsWith('Enter') || x.startsWith('Exit') || x === 'Half' ? '' : 'num', x))
  const th = el('thead'); th.append(h); t.append(th)
  const tb = el('tbody')
  for (const c of j.cells) {
    for (const [name, s] of [['1st', c.first_half], ['2nd', c.second_half]]) {
      const tr = el('tr')
      tr.append(el('td', null, name === '1st' ? `-${c.entry_pct}%` : ''), el('td', null, name === '1st' ? (c.exit === 'par' ? 'par' : `-${c.entry_pct / 2}%`) : ''), el('td', null, name),
        el('td', 'num', String(s.trades)), el('td', 'num', s.trades ? pct(s.median_gross_return_pct) : 'n/a'), el('td', 'num', s.trades ? pct(s.median_return_pct) : 'n/a'), el('td', 'num', s.trades ? pct(s.worst_return_pct) : 'n/a'),
        el('td', 'num', s.trades ? (s.median_premium_captured_pts > 0 ? '+' : '') + s.median_premium_captured_pts.toFixed(2) + ' pts' : 'n/a'), el('td', 'num', String(s.died)))
      tb.append(tr)
    }
  }
  t.append(tb)
  box.append(t)
  const v = j.venue
  const under = (j.excluded || []).filter((x) => x.why === 'under_floor').length
  const shallower = (j.excluded || []).filter((x) => x.why === 'not_deepest').length
  box.append(el('div', 'attr', v
    ? `Venue: ${v.dex} (${depth(v.depth_usd)} today, ${v.hours} h, cost ${v.cost_per_side_pct}% a side). Left out: ${under} pool(s) under the $${j.min_depth_usd} floor, ${shallower} shallower pool(s) above it.`
    : 'No pool at or above the floor: nothing to trade.'))
  for (const n of j.notes || []) box.append(el('div', 'attr', n))
  box.append(el('div', 'flag info', 'A return includes the share\'s own move while the position was open; "premium closed" is the part that came from the premium. Past hours are not a forecast. Not advice.'))
  box.append(attr('Pool candles: on-chain data provided by ', GT, '. Share bars: Alpaca. Multipliers: Backed.'))
}

const closeDetail = () => {
  if ($('#detail').hidden) return
  $('#detail').hidden = true
  if (quoteAgeTimer) { clearInterval(quoteAgeTimer); quoteAgeTimer = null }
  const back = detailOpener && detailOpener.isConnected ? detailOpener : document.querySelector('#board tbody tr')
  if (back && back.focus) back.focus({ preventScroll: true })
  detailOpener = null
}
$('#detail .close').addEventListener('click', closeDetail)
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail() })
// A click anywhere outside the panel closes it, except on what opens a panel (a row, a trap tile): that click opens
// the next token instead. The click that opened this panel is the same event and must not close it.
document.addEventListener('click', (e) => {
  // A button the panel re-rendered is detached by now: it was inside the panel, so it never closes it.
  if ($('#detail').hidden || !(e.target instanceof Element) || !e.target.isConnected) return
  if (e.target.closest('#detail, #board tbody tr, .trap')) return
  closeDetail()
})
for (const id of ['#hide-red', '#only-deep']) $(id).addEventListener('change', drawBoard)
$('#premium-sort').addEventListener('click', () => {
  premiumSort = { reliable: 'absolute', absolute: 'high', high: 'low', low: 'reliable' }[premiumSort]
  $('#sort-mark').textContent = SORT_LABEL[premiumSort]
  drawBoard()
})
for (const b of document.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('.tabs button')) x.setAttribute('aria-selected', String(x === b))
    $('#board-tab').hidden = b.dataset.tab !== 'board'
    $('#method-tab').hidden = b.dataset.tab !== 'method'
  })
}

// The widest gap a trader could act on, and what a real Jupiter trade leaves of it. One quote per new headline row
// and side, not per refresh: the quote route is rate-limited per address and the page should not spend it.
let headlineKey = null
async function drawHeadline (b) {
  const box = $('#headline')
  const closed = window.DeskPlain.closedText(b?.session)
  if (closed) {
    const key = 'closed:' + closed.text
    if (key === headlineKey) return
    headlineKey = key
    box.replaceChildren(headlineCell('Live gap', closed.title, 'closed'), headlineCell('Why', closed.why))
    if (closed.opens) box.append(headlineCell('Live again', closed.opens))
    box.append(el('p', 'headline-note', 'Every premium below is against the last share price.'))
    box.setAttribute('aria-label', closed.text)
    box.className = 'headline is-closed'
    box.hidden = false
    return
  }
  const row = window.DeskPlain.pickHeadline(b?.rows)
  if (!row) { box.hidden = true; headlineKey = null; return }
  const side = window.DeskPlain.sideFor(row)
  const key = row.mint + ':' + side + ':' + row.headline.premium_pct
  if (key === headlineKey) return
  headlineKey = key
  // Nothing is shown until the quote is in: without it the gap is a pool print, and a failed quote shows nothing.
  const q = await getJson('/api/quote?' + new URLSearchParams({ mint: row.mint, side, size_usd: '1000' }))
  if (headlineKey !== key) return
  const h = window.DeskPlain.headlineParts(row, q)
  if (!h) { box.hidden = true; headlineKey = null; return }
  const sign = (s) => (s > 0 ? 'pos' : s < 0 ? 'neg' : '')
  const arrow = el('span', 'headline-arrow', '→'); arrow.setAttribute('aria-hidden', 'true')
  box.replaceChildren(
    headlineCell('Widest gap, pools $50k+', h.symbol, 'symbol'),
    headlineCell('Pool vs share', h.board, 'prem ' + sign(h.board_sign)),
    arrow,
    headlineCell(`Real ${h.size} Jupiter ${h.side}`, h.after, 'prem ' + sign(h.after_sign)),
    gapChip(h.survives))
  box.setAttribute('aria-label', window.DeskPlain.headlineText(row, q))
  box.className = 'headline'
  box.hidden = false
}
function gapChip (survives) {
  const c = el('span', 'headline-chip ' + (survives ? 'holds' : 'gone'), survives ? 'gap holds' : 'gap is gone')
  c.tabIndex = 0
  c.dataset.tip = survives ? 'A real trade still gets the gap after its costs.' : 'A real trade costs more than the gap is worth.'
  return c
}
function headlineCell (label, value, cls) {
  const c = el('div', 'headline-cell')
  c.append(el('span', 'headline-label', label), el('span', 'headline-value' + (cls ? ' ' + cls : ''), value))
  return c
}

// The 7-day charts come apart from the board and change only every few hours: fetched once, then every 10 minutes.
let trails = {}
let trailsAt = 0
const SVG_NS = 'http://www.w3.org/2000/svg'
const svgEl = (tag, attrs) => { const e = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); return e }
let sparkSeq = 0
function drawSpark (cell, mint) {
  const g = window.DeskPlain.sparkGeometry(trails[mint]?.points)
  if (!g) {
    if (!trails[mint]) return
    const none = el('span', 'spark-none', 'too few trades')
    none.tabIndex = 0
    none.dataset.tip = 'Its pools traded in too few market hours this week to draw a line.'
    cell.append(none)
    return
  }
  const id = 'spark-fill-' + (++sparkSeq)
  const svg = svgEl('svg', { viewBox: `0 0 ${g.w} ${g.h}`, class: 'spark', role: 'img', 'aria-label': window.DeskPlain.sparkLabel(g) })
  const other = trails[mint].drawn_from && trails[mint].drawn_from !== trails[mint].pool
  const label = window.DeskPlain.sparkLabel(g) + (other ? ' Drawn from another deep pool of this token: the one priced today has too little history.' : '')
  svg.setAttribute('aria-label', label)
  const title = svgEl('title'); title.textContent = label; svg.append(title)
  const defs = svgEl('defs'); const grad = svgEl('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' })
  grad.append(svgEl('stop', { offset: '0%', class: 'spark-stop-top' }), svgEl('stop', { offset: '100%', class: 'spark-stop-bottom' }))
  defs.append(grad); svg.append(defs)
  svg.append(svgEl('path', { d: g.area, fill: `url(#${id})`, class: 'spark-area' }))
  svg.append(svgEl('line', { x1: 0, x2: g.w, y1: g.zeroY, y2: g.zeroY, class: 'spark-zero' }))
  svg.append(svgEl('path', { d: g.line, class: 'spark-line' }))
  cell.append(svg)
}
async function loadTrails () {
  if (Date.now() - trailsAt < 10 * 60e3) return false
  try { const j = await fetch('/api/trails').then((x) => x.json()); if (j && j.trails) { trails = j.trails; trailsAt = Date.now(); return true } } catch (_) {}
  return false
}

async function load () {
  try { const j = await fetch('/api/board').then((x) => x.json()); if (j.rows) board = j } catch (_) {}
  await loadTrails()
  drawBoard()
}
load()
setInterval(load, 60e3)
