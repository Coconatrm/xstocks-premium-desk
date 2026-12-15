// apps/solana-premium-desk/server.mjs: the desk's web server. No framework, no build step: `node server.mjs`.
//
// Routes
//   GET /                         the page (public/)
//   GET /api/board                the latest board (refreshed in the background)
//   GET /api/lookalikes?symbol=X  tokens on Solana trading under an official symbol with another mint
//   GET /api/health               plan, last refresh, sources
//   GET /api/quote?mint=M&side=S&size_usd=N  current Jupiter execution cost
//   GET /api/backtest?mint=M      the discount-entry grid on hourly history (needs Alpaca keys)
//   GET /api/trails               each token's premium over the last 7 days of traded hours (the board's small chart)
//
// Environment (see .env.example; nothing here is ever printed):
//   COINGECKO_API_KEY_HACKATHON or COINGECKO_API_KEY, COINGECKO_PLAN (pro|demo)  CoinGecko access; none = keyless
//   SOLANA_RPC_URL     a Solana RPC (default: the public mainnet endpoint)
//   SOLANA_RPC_FALLBACK  off: no free public fallback when that RPC fails (default: four more public endpoints)
//   SOLANA_RPC_RESERVE_URL  a keyed endpoint of our own, asked after every public one
//   PORT               default 8787;  HOST default 127.0.0.1
//   DESK_MAX_TOKENS    tokens on the board (default 60 with a key, 12 without)
//   DESK_REFRESH_MS    refresh period (default 5 min with a key, 20 min without)
//   DESK_CLOSED_REFRESH_MS  refresh period while US equities are closed (default 15 min with a key): no share price moves
//   DESK_DATA_DIR      where the last issuer quotes are kept for the weekend carry (default ./data)

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from './lib/coingecko.mjs'
import { createSolana } from './lib/solana-mint.mjs'
import { createReference } from './lib/reference.mjs'
import { lastSessionClose } from './lib/history.mjs'
import { createDesk } from './lib/desk.mjs'
import { usEquitySession } from './lib/session.mjs'
import { createBacktester } from './lib/backtest-run.mjs'
import { createTrail } from './lib/trail.mjs'
import { PRICE_BASIS } from './lib/premium.mjs'
import { createJupiter, executionPriceUsd, toRawAmount } from '../solana-common/lib/jupiter.mjs'
import { clientKey, createRateLimiter } from '../solana-common/lib/limits.mjs'
import { versionAssetUrls } from '../solana-common/lib/asset-version.mjs'

// HTTPS-only for a year, no window.opener across origins, and no browser features the page never uses (outside audit 14.12).
const HARDENING = Object.freeze({ 'strict-transport-security': 'max-age=31536000', 'cross-origin-opener-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()' })
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC = path.join(HERE, 'public')
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const USDC_DECIMALS = 6
// Failures answer 503, not 502: Cloudflare swaps an origin 502 for its own HTML page and the reason is lost (audit 14.12).
const QUOTE_TTL_MS = 20_000
const QUOTE_TIMEOUT_MS = 10_000
const QUOTE_CACHE_MAX = 200
const QUOTE_WAITING_MAX = 5
const BOARD_MAX_AGE_MS = 24 * 3600e3
const STATIC_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
const STATIC_FILES = new Set(['index.html', 'style.css', 'app.js', 'theme.js', 'plain.js', 'favicon-light.png', 'favicon-dark.png', 'logo-light.png', 'logo-dark.png', 'logo-linen.png', 'og.jpg', 'fonts/martian-mono-latin.woff2'])

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2' }
// A person who mistypes an address gets a page with a way back; an API client still gets JSON.
const NOT_FOUND_HTML = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Not found: xStocks Premium Desk</title><link rel="stylesheet" href="/style.css"></head><body><main class="not-found"><h1>Nothing here</h1><p>This address is not a page of xStocks Premium Desk.</p><p><a href="/">Go to xStocks Premium Desk</a></p></main></body></html>'
const wantsHtml = (req, pathname) => !pathname.startsWith('/api/') && /text\/html/.test(req.headers.accept || '')
const send = (res, code, body, type = 'application/json; charset=utf-8', headers = {}) => {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...HARDENING, ...headers })
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
}

const decimalString = (value, decimals) => {
  const fixed = value.toFixed(decimals)
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed
}

export function loadBoardFile ({ boardFile, now = Date.now, log = (line) => console.error(line) }) {
  if (!fs.existsSync(boardFile)) return null
  try {
    const saved = JSON.parse(fs.readFileSync(boardFile, 'utf8'))
    const builtAt = Date.parse(saved?.refreshed_at)
    if (!saved || typeof saved !== 'object' || !Array.isArray(saved.rows) || !Number.isFinite(builtAt)) throw new Error('invalid_board')
    return { ...saved, restored: true, stale: saved.stale === true || now() - builtAt > BOARD_MAX_AGE_MS }
  } catch {
    log('board restore ignored: invalid board file')
    return null
  }
}

export function saveBoardFile ({ boardFile, board }) {
  const tmp = boardFile + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(board))
  fs.renameSync(tmp, boardFile)
}

// A board restored from disk at startup is quoted against while it is younger than this: two refresh periods. Older,
// the quote waits for the first fresh build (audit 14.12: quotes were off for 83-131 s after every restart).
export const RESTORED_QUOTE_MAX_AGE_MS = 10 * 60e3

export function createQuoteService ({
  desk,
  jupiter,
  reference = null,
  restoredMaxAgeMs = RESTORED_QUOTE_MAX_AGE_MS,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = (message) => console.error(message)
}) {
  const cache = new Map()
  let queue = Promise.resolve()
  let lastCallAt = -Infinity
  let queued = 0

  const withTimeout = (promise) => new Promise((resolve, reject) => {
    const timer = setTimer(() => reject(new Error('quote_timeout')), QUOTE_TIMEOUT_MS)
    Promise.resolve(promise).then(resolve, reject).finally(() => clearTimer(timer))
  })

  const enqueue = (args) => {
    if (queued >= QUOTE_WAITING_MAX + 1) return null
    queued++
    const call = queue.then(async () => {
      const delay = Math.max(0, 1000 - (now() - lastCallAt))
      if (delay) await sleep(delay)
      lastCallAt = now()
      try {
        return await withTimeout(jupiter.quote(args))
      } finally {
        queued--
      }
    })
    queue = call.catch(() => {})
    return call
  }

  const cacheSet = (key, body) => {
    const at = now()
    for (const [cachedKey, cached] of cache) {
      if (at - cached.at >= QUOTE_TTL_MS) cache.delete(cachedKey)
    }
    cache.delete(key)
    cache.set(key, { at, body })
    while (cache.size > QUOTE_CACHE_MAX) cache.delete(cache.keys().next().value)
  }

  return async ({ mint, side, sizeUsd }) => {
    const currentBoard = desk.board()
    if (currentBoard?.restored) {
      const ageMs = now() - Date.parse(currentBoard.refreshed_at)
      if (!(ageMs >= 0 && ageMs <= restoredMaxAgeMs)) return { status: 409, body: { ok: false, error: 'board_restored' } }
    }
    const row = currentBoard?.rows?.find((item) => item.mint === mint)
    if (!row) return { status: 404, body: { error: 'not_on_board' } }
    if (currentBoard?.stale) return { status: 409, body: { ok: false, error: 'board_stale' } }
    const redFlags = Array.isArray(row.flags) ? row.flags.filter((flag) => flag?.level === 'red') : []
    const marketClosedOnly = row.worst === 'red' && redFlags.length === 1 && redFlags[0].code === 'market_not_regular'
    if (row.worst === 'red' && !marketClosedOnly) return { status: 409, body: { ok: false, error: 'row_flagged' } }
    if (side !== 'buy' && side !== 'sell') return { status: 400, body: { error: 'bad_side' } }
    if (!Number.isFinite(sizeUsd) || sizeUsd < 1 || sizeUsd > 100_000) return { status: 400, body: { error: 'bad_size_usd' } }
    const usedSizeUsd = Math.round(sizeUsd)
    if (!Number.isInteger(row.decimals) || row.decimals < 0 || !(row.headline?.price_usd > 0) || !(row.reference?.price > 0) || !(row.multiplier > 0)) {
      return { status: 503, body: { ok: false, error: 'board_price_unavailable' } }
    }

    const key = `${mint}:${side}:${usedSizeUsd}:${marketClosedOnly ? "closed" : "open"}`
    const cached = cache.get(key)
    if (cached && now() - cached.at < QUOTE_TTL_MS) return { status: 200, body: cached.body }

    const poolPrice = row.headline.price_usd
    const inputMint = side === 'buy' ? USDC_MINT : mint
    const outputMint = side === 'buy' ? mint : USDC_MINT
    const inputDecimals = side === 'buy' ? USDC_DECIMALS : row.decimals
    const outputDecimals = side === 'buy' ? row.decimals : USDC_DECIMALS
    const inputUi = side === 'buy' ? usedSizeUsd : usedSizeUsd / poolPrice
    let quote
    try {
      const pending = enqueue({ inputMint, outputMint, amount: toRawAmount(decimalString(inputUi, inputDecimals), inputDecimals) })
      if (!pending) return { status: 503, body: { ok: false, error: 'busy' } }
      quote = await pending
    } catch (error) {
      const timedOut = error?.message === 'quote_timeout'
      log(timedOut ? 'quote failed: timeout' : 'quote failed: exception')
      return { status: 503, body: { ok: false, error: timedOut ? 'quote_timeout' : 'quote_failed' } }
    }
    if (!quote?.ok) {
      const errorCode = typeof quote?.error === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(quote.error) ? quote.error : 'quote_failed'
      log(`quote failed: ${errorCode}`)
      return { status: 503, body: { ok: false, error: errorCode } }
    }

    const execPrice = executionPriceUsd({ quote, side, inDecimals: inputDecimals, outDecimals: outputDecimals })
    if (!(execPrice > 0)) return { status: 503, body: { ok: false, error: 'bad_execution_price' } }
    // Positive cost always means worse than the pool: a higher buy price or a lower sell price.
    const costPct = (side === 'buy' ? execPrice / poolPrice - 1 : 1 - execPrice / poolPrice) * 100
    // The share price is read again now, not taken from the board: the board can be minutes old and a share moves
    // (audit 14.12: TSLAx showed a buy and a sell both above fair at the open). The issuer's quote is cached 60 s.
    // A carried or failed fresh read falls back to the board's price, and the answer says which one it used.
    let shareRef = { price: row.reference.price, age_s: row.reference.age_s ?? null, carried: Boolean(row.reference.carried), fresh: false }
    if (!marketClosedOnly && reference && row.ticker) {
      try {
        const live = await reference.share(row.ticker)
        if (live?.price > 0 && !live.carried && Number.isFinite(live.as_of)) shareRef = { price: live.price, age_s: Math.max(0, Math.round(now() / 1000 - live.as_of)), carried: false, fresh: true }
      } catch (_) {}
    }
    const referencePrice = shareRef.price * (PRICE_BASIS === 'raw' ? row.multiplier : 1)
    const premiumAfterCost = marketClosedOnly ? null : (execPrice / referencePrice - 1) * 100
    const body = {
      ok: true,
      mint,
      symbol: row.symbol,
      side,
      size_usd: usedSizeUsd,
      exec_price_usd: execPrice,
      pool_price_usd: poolPrice,
      reference_price_usd: marketClosedOnly ? null : referencePrice,
      cost_vs_pool_pct: costPct,
      premium_after_cost_pct: premiumAfterCost,
      note: marketClosedOnly ? 'market closed: no current share price' : null,
      board_refreshed_at: currentBoard?.refreshed_at || null,
      reference_age_s: shareRef.age_s,
      reference_carried: shareRef.carried,
      reference_read_now: shareRef.fresh,
      worst_flag: row.worst || 'ok',
      route_labels: [...new Set((quote.route || []).map((step) => step.label).filter(Boolean))],
      fetched_at: quote.fetched_at || new Date(now()).toISOString(),
      source: 'Jupiter quote, nothing signed'
    }
    cacheSet(key, body)
    return { status: 200, body }
  }
}

export function createHttpServer ({ desk, backtester, trail = null, cg, jupiter, reference = null, now, sleep, publicDir = PUBLIC, env = {} }) {
  const quoteService = createQuoteService({ desk, jupiter, reference, now, sleep })
  const rateValue = Number(env.DESK_RATE_PER_MIN)
  const limiter = createRateLimiter({ perMinute: Number.isFinite(rateValue) && rateValue > 0 ? rateValue : 60, now: now || Date.now })
  const server = http.createServer(async (req, res) => {
    try {
      let url
      try {
        url = new URL(req.url, 'http://x')
      } catch {
        return send(res, 400, { error: 'bad_request_target' })
      }
      // HEAD of a page answers like GET without a body (Node drops it), so an uptime monitor sees the site up. Not on the
      // API: a HEAD there would still spend a Jupiter quote.
      const isHead = req.method === 'HEAD' && !url.pathname.startsWith('/api/')
      if (req.method !== 'GET' && !isHead) return send(res, 405, { error: 'method_not_allowed' }, 'application/json; charset=utf-8', { allow: url.pathname.startsWith('/api/') ? 'GET' : 'GET, HEAD' })
      if (url.pathname === '/api/board') {
        const current = desk.board()
        // A restored board ages while it waits for a fresh build: staleness is judged when it is read.
        if (current?.restored && Date.now() - Date.parse(current.refreshed_at) > BOARD_MAX_AGE_MS) return send(res, 200, { ...current, stale: true })
        return send(res, 200, current || { pending: true })
      }
      if (url.pathname === '/api/trails') {
        const all = trail ? trail.all() : {}
        const trails = {}
        for (const [mint, t] of Object.entries(all)) trails[mint] = { points: t.points || [], error: t.error || null, computed_at: t.computed_at || null }
        return send(res, 200, { days: 7, source: 'CoinGecko onchain OHLCV (pool), Alpaca hourly bars (share), Backed multipliers', trails })
      }
      if (url.pathname === '/api/health') { const b = desk.board(); return send(res, 200, { plan: cg.plan, refreshed_at: b?.refreshed_at || null, sources: b?.sources || null, tokens: b?.rows?.length || 0 }) }
      if (url.pathname === '/api/quote' || url.pathname === '/api/lookalikes' || url.pathname === '/api/backtest') {
        const taken = limiter.take(clientKey(req))
        if (!taken.ok) return send(res, 429, { error: 'rate_limited', retry_after_s: taken.retry_after_s }, 'application/json; charset=utf-8', { 'retry-after': String(taken.retry_after_s) })
      }
      if (url.pathname === '/api/quote') {
        const result = await quoteService({ mint: url.searchParams.get('mint') || '', side: url.searchParams.get('side') || '', sizeUsd: Number(url.searchParams.get('size_usd')) })
        return send(res, result.status, result.body)
      }
      if (url.pathname === '/api/lookalikes') {
        const s = url.searchParams.get('symbol') || ''
        if (!/^[A-Za-z0-9.]{1,16}$/.test(s)) return send(res, 400, { error: 'bad_symbol' })
        return send(res, 200, await desk.lookalikes(s))
      }
      if (url.pathname === '/api/backtest') {
        const mint = url.searchParams.get('mint') || ''
        const row = desk.board()?.rows?.find((r) => r.mint === mint)
        if (!row || !row.ticker) return send(res, 404, { error: 'not_on_board', note: 'Backtests run for tokens on the board that are on the issuer list.' })
        return send(res, 200, await backtester.run({ mint: row.mint, symbol: row.symbol, ticker: row.ticker, multiplier: row.multiplier }))
      }
      const rel = url.pathname === '/' ? 'index.html' : url.pathname === '/favicon.ico' ? 'favicon-light.png' : url.pathname.slice(1)
      if (!STATIC_FILES.has(rel)) return wantsHtml(req, url.pathname) ? send(res, 404, NOT_FOUND_HTML, 'text/html; charset=utf-8', { 'content-security-policy': STATIC_CSP }) : send(res, 404, { error: 'not_found' })
      const file = path.normalize(path.join(publicDir, rel))
      if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: 'not_found' })
      // The page names its script and stylesheet with a content hash, so no cache can pair new HTML with old assets.
      const body = rel === 'index.html'
        ? versionAssetUrls(fs.readFileSync(file, 'utf8'), Object.fromEntries(['style.css', 'app.js', 'theme.js', 'plain.js'].map((name) => ['/' + name, fs.readFileSync(path.join(publicDir, name))])))
        : fs.readFileSync(file)
      return send(res, 200, body, TYPES[path.extname(file)] || 'application/octet-stream', {
        'content-security-policy': STATIC_CSP,
        'referrer-policy': 'no-referrer'
      })
    } catch (_) {
      return send(res, 500, { error: 'internal' })
    }
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 15_000
  return server
}

export function startServer (options = {}) {
  // A .env beside this file is loaded when present (Node 20.12+ process.loadEnvFile). Variables already set in the
  // environment win: loadEnvFile does not overwrite them. Nothing from it is ever printed.
  const ENV_FILE = path.join(HERE, '.env')
  if (fs.existsSync(ENV_FILE) && typeof process.loadEnvFile === 'function') {
    try { process.loadEnvFile(ENV_FILE) } catch (_) { console.error('could not read .env (values not shown)') }
  }

  const { env = process.env } = options
  const cg = createClient({ env })
  const keyed = cg.plan !== 'public'
  const maxTokens = Number(env.DESK_MAX_TOKENS) || (keyed ? 60 : 12)
  const refreshMs = Number(env.DESK_REFRESH_MS) || (keyed ? 5 * 60e3 : 20 * 60e3)
  // Overnight and at weekends the share side of every premium is a held last close, so a build every refreshMs spends
  // CoinGecko credits on a board that barely moves; the tick still runs every refreshMs and skips until this has passed.
  const closedRefreshMs = Math.max(refreshMs, Number(env.DESK_CLOSED_REFRESH_MS) || (keyed ? 15 * 60e3 : 20 * 60e3))
  let lastBuildAt = 0
  const dataDir = env.DESK_DATA_DIR || path.join(HERE, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  const quotesFile = path.join(dataDir, 'last-quotes.json')
  const boardFile = path.join(dataDir, 'board.json')
  const restoredBoard = loadBoardFile({ boardFile })
  const reference = createReference({ lastClose: (ticker, window) => lastSessionClose(ticker, window, { env }) })
  try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(quotesFile, 'utf8')))) reference.lastSeen.set(k, v) } catch (_) {}
  const saveQuotes = () => { const tmp = quotesFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(reference.lastSeen))); fs.renameSync(tmp, quotesFile) }
  const desk = createDesk({ cg, solana: createSolana({ env }), reference, maxTokens, initialBoard: restoredBoard, log: (m) => console.log(new Date().toISOString(), m) })
  const backtester = createBacktester({ cg, dataDir, env })
  const trail = createTrail({ cg, dataDir, env, log: (m) => console.log(new Date().toISOString(), m) })
  const server = createHttpServer({ desk, backtester, trail, cg, jupiter: createJupiter({ env }), reference, env })
  let running = false
  async function tick () {
    if (running) return
    if (lastBuildAt && usEquitySession(Date.now()).session === 'closed' && Date.now() - lastBuildAt < closedRefreshMs - 5e3) return
    running = true
    lastBuildAt = Date.now()
    try {
      const refreshed = await desk.refresh()
      if (refreshed && Array.isArray(refreshed.rows) && refreshed.stale !== true && refreshed.restored !== true) saveBoardFile({ boardFile, board: refreshed })
      saveQuotes()
      // The 7-day charts are rebuilt in the background: the board never waits on them.
      if (refreshed && Array.isArray(refreshed.rows)) trail.refresh(refreshed.rows).catch((e) => console.error('trails failed:', String(e && e.message || e).slice(0, 200)))
    } catch (e) { console.error('refresh failed:', String(e && e.message || e).slice(0, 200)) } finally { running = false }
  }
  const port = Number(env.PORT) || 8787
  server.listen(port, env.HOST || '127.0.0.1', () => {
    console.log(`desk on http://${env.HOST || '127.0.0.1'}:${port} (CoinGecko plan: ${cg.plan}, ${maxTokens} tokens, refresh every ${Math.round(refreshMs / 60e3)} min)`)
    tick()
    setInterval(tick, refreshMs).unref?.()
  })
  return server
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) startServer()
