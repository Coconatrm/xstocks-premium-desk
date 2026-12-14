// apps/solana-premium-desk/lib/desk.mjs: one refresh of the board, from the sources to the rows the page shows.
//
//   1. Universe: CoinGecko's `xstocks-ecosystem` category (coins/markets), joined to each coin's Solana mint
//      (coins/list?include_platform=true). A coin whose Solana mint is not on the issuer's list is kept and flagged.
//   2. Identity and trading state: the issuer's list (backed.mjs).
//   3. Pools: CoinGecko onchain token pools (network `solana`), first page, deepest first.
//   4. The mint on chain (solana-mint.mjs), the share quote and multiplier (reference.mjs), the session (session.mjs).
//   5. evaluate() per token (premium.mjs).
// A source that fails is named in the board's `sources` block; the rows it would have fed say what they miss.

import { categoryMarkets, coinsListWithPlatforms, tokenPools, searchPools, ATTRIBUTION } from './coingecko.mjs'
import { poolRows, mintOf } from './pools.mjs'
import { fetchOfficialList } from './backed.mjs'
import { usEquitySession, nextSessionOpen } from './session.mjs'
import { evaluate, MIN_POOL_LIQUIDITY_USD } from './premium.mjs'

export const CATEGORY = 'xstocks-ecosystem'
export const US_MICS = new Set(['XNYS', 'XNAS', 'ARCX', 'BATS', 'XASE'])
export const BUILD_CONCURRENCY = 6
const LIST_TTL_MS = 6 * 3600e3
const LIST_STALE_MS = 24 * 3600e3

/** CoinGecko markets rows + coins/list -> [{ coingecko_id, mint, symbol, name, cg_price, cg_updated, market_cap }] */
export function joinUniverse (markets, coinsList) {
  const mintById = new Map()
  for (const c of Array.isArray(coinsList) ? coinsList : []) {
    const m = c?.platforms?.solana
    if (typeof c?.id === 'string' && typeof m === 'string' && m) mintById.set(c.id, m)
  }
  const out = []
  for (const r of Array.isArray(markets) ? markets : []) {
    const mint = mintById.get(r?.id)
    if (!mint) continue
    out.push({ coingecko_id: r.id, mint, symbol: r.symbol, name: r.name, cg_price: Number(r.current_price) || null, cg_updated: r.last_updated || null, market_cap: Number(r.market_cap) || 0 })
  }
  return out.sort((a, b) => b.market_cap - a.market_cap)
}

const FACTS_CARRY_MS = 6 * 60 * 60e3
// CoinGecko credits (14.12): the pools read is one call per token per build, the bulk of the desk's spend. A token
// whose last read found no pool holding MIN_POOL_LIQUIDITY_USD sets no premium on this board, so its pools are read
// again every THIN_POOLS_TTL_MS instead of every build; a token that gains a deep pool shows it within that time.
export const THIN_POOLS_TTL_MS = 30 * 60e3

export function createDesk ({ cg, solana, reference, fetchImpl = fetch, now = () => Date.now(), maxTokens = 40, log = () => {}, initialBoard = null }) {
  let official = null, officialAt = 0, officialError = null
  let coinsList = null, coinsListAt = 0
  // The last mint facts read on chain. Mint state (decimals, multiplier, pause, delegate) changes rarely, so when the
  // RPC fails a build uses these for up to FACTS_CARRY_MS and says so in sources, instead of dropping every premium
  // (audit 14.12: one public-RPC timeout left all 60 rows without a premium for a whole refresh).
  let lastFacts = null, lastFactsAt = 0
  let board = initialBoard
  let refreshFlight = null
  const lookalikeCache = new Map()
  const poolsRead = new Map() // mint -> { at, pr }: the last pools answer, reused only for a token with no deep pool

  async function officialList () {
    if (official && now() - officialAt < LIST_TTL_MS) return official
    try { official = await fetchOfficialList({ fetchImpl }); officialAt = now(); officialError = null } catch (e) { officialError = String(e.message || e) }
    return official
  }

  async function doRefresh () {
    const started = now()
    const sources = {}
    const list = await officialList()
    sources.issuer_list = list ? { ok: true, tokens: list.size, as_of: new Date(officialAt).toISOString(), error: officialError } : { ok: false, error: officialError }

    if (!coinsList || now() - coinsListAt > LIST_TTL_MS) {
      const r = await coinsListWithPlatforms(cg)
      if (r.ok) { coinsList = r.body; coinsListAt = now() }
      sources.coins_list = { ok: r.ok, error: r.ok ? null : r.error }
    }
    const mk = await categoryMarkets(cg, CATEGORY)
    sources.category = { ok: mk.ok, error: mk.ok ? null : mk.error, category: CATEGORY }
    if (!mk.ok || !coinsList) {
      board = { ...(board || {}), rows: Array.isArray(board?.rows) ? board.rows : [], error: 'coingecko_unavailable', sources, stale: true }
      return board
    }

    const universe = joinUniverse(mk.body, coinsList).slice(0, maxTokens)
    let facts = new Map()
    let rpcError = null
    for (let attempt = 0; attempt < 2; attempt++) {
      try { facts = await solana.mints(universe.map((u) => u.mint)); rpcError = null; break } catch (e) { rpcError = String(e.message || e) }
    }
    if (!rpcError) {
      lastFacts = facts; lastFactsAt = now()
      sources.solana_rpc = { ok: true, endpoint: solana.last_endpoint ?? null }
    } else if (lastFacts && now() - lastFactsAt <= FACTS_CARRY_MS) {
      facts = lastFacts
      sources.solana_rpc = { ok: false, error: rpcError, carried: true, facts_age_s: Math.round((now() - lastFactsAt) / 1000) }
      log(`solana rpc failed twice, mint facts carried from ${sources.solana_rpc.facts_age_s} s ago`)
    } else {
      sources.solana_rpc = { ok: false, error: rpcError }
      log('solana rpc failed twice and no earlier mint facts: rows have no premium')
    }

    const nowMs = now()
    const sessionNow = usEquitySession(nowMs)
    // A closed board says when it prices live again, so the page can say it instead of going blank.
    const session = sessionNow.session === 'closed' ? { ...sessionNow, next_open_ms: nextSessionOpen(nowMs) } : sessionNow
    // Rows are built BUILD_CONCURRENCY at a time (audit 14.12: one by one took 70-131 s for 60 tokens, so the share
    // prices at the start of a build were minutes old by its end). The order of the board stays the universe's order.
    let poolsFetched = 0, poolsReused = 0
    const buildRow = async (u) => {
      const issuer = list?.get(u.mint) || null
      const ticker = issuer?.ticker || null
      const last = poolsRead.get(u.mint)
      const lastThin = last && last.pr.ok && !poolRows(last.pr.body, u.mint).some((p) => (p.liquidity_usd || 0) >= MIN_POOL_LIQUIDITY_USD)
      let pr, poolsAt
      if (lastThin && now() - last.at < THIN_POOLS_TTL_MS) { pr = last.pr; poolsAt = last.at; poolsReused++ } else {
        pr = await tokenPools(cg, u.mint); poolsAt = now(); poolsFetched++
        if (pr.ok) poolsRead.set(u.mint, { at: poolsAt, pr }); else poolsRead.delete(u.mint)
      }
      const pools = pr.ok ? poolRows(pr.body, u.mint) : []
      const [ref, mult] = ticker ? await Promise.all([reference.share(ticker), reference.multiplier(issuer.symbol)]) : [{ price: null, reason: 'not_on_issuer_list' }, null]
      const row = evaluate({
        token: { mint: u.mint, symbol: issuer?.symbol || String(u.symbol || '').toUpperCase(), ticker },
        issuer, facts: facts.get(u.mint) || null, pools,
        reference: ref.price != null ? ref : null,
        // The calendar here is the US one: a share listed elsewhere (Hong Kong, Xetra, London) gets no session verdict.
        session: !issuer || US_MICS.has(issuer.exchange_mic) ? session : { session: 'unknown', reason: `listed on ${issuer.exchange_mic || 'an unnamed exchange'}, not a US exchange: session not checked` },
        issuerMultiplier: mult, nowMs,
      })
      row.decimals = facts.get(u.mint)?.decimals ?? null
      row.pools_read_at = new Date(poolsAt).toISOString()
      row.name = u.name
      row.coingecko = { id: u.coingecko_id, price_usd: u.cg_price, updated: u.cg_updated, market_cap: u.market_cap }
      row.reference_reason = ref.price != null ? null : ref.reason
      row.issuer_state = issuer ? { period: issuer.period, open_now: issuer.open_now, hours_mode: issuer.hours_mode, halted: issuer.halted } : null
      if (!pr.ok) row.flags.push({ code: 'pools_unavailable', level: 'red', text: `CoinGecko onchain did not answer for this token (${pr.error}).` })
      if (list && nowMs - officialAt > LIST_STALE_MS) row.flags.push({ code: 'issuer_list_stale', level: 'red', text: 'The issuer list is more than 24 hours old.' })
      row.worst = row.flags.some((f) => f.level === 'red') ? 'red' : row.flags.some((f) => f.level === 'amber') ? 'amber' : 'ok'
      return row
    }
    const rows = new Array(universe.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(BUILD_CONCURRENCY, universe.length) }, async () => {
      while (next < universe.length) { const i = next++; rows[i] = await buildRow(universe[i]) }
    }))
    sources.pools = { fetched: poolsFetched, reused: poolsReused, reuse_ttl_s: THIN_POOLS_TTL_MS / 1000 }
    board = {
      // Stamped at the START of the build, when the session was read and the first prices fetched: the board is never
      // presented as fresher than its oldest number (audit 14.12: a board built 09:28-09:31 ET said "pre" after the open).
      refreshed_at: new Date(started).toISOString(),
      took_ms: now() - started,
      plan: cg.plan,
      session,
      category: CATEGORY,
      attribution: ATTRIBUTION,
      sources,
      stale: false,
      restored: false,
      rows,
    }
    log(`board: ${rows.length} tokens in ${board.took_ms} ms (plan ${cg.plan})`)
    return board
  }

  function refresh () {
    if (refreshFlight) return refreshFlight
    refreshFlight = doRefresh().catch((e) => {
      log(`refresh failed: ${String(e?.message || e)}`)
      board = { ...(board || {}), rows: Array.isArray(board?.rows) ? board.rows : [], error: 'refresh_failed', stale: true }
      return board
    }).finally(() => { refreshFlight = null })
    return refreshFlight
  }

  /** Tokens on Solana whose pools carry this symbol but whose mint is not the issuer's. */
  async function lookalikes (symbol) {
    const key = String(symbol || '').toUpperCase()
    const c = lookalikeCache.get(key)
    if (c && now() - c.at < 30 * 60e3) return c.value
    const list = await officialList()
    if (!list) return { ok: false, error: 'issuer_list_unavailable' }
    const r = await searchPools(cg, symbol)
    if (!r.ok) return { ok: false, error: r.error }
    const found = new Map()
    for (const p of Array.isArray(r.body?.data) ? r.body.data : []) {
      const a = p.attributes || {}, rel = p.relationships || {}
      const [bs, qs] = String(a.name || '').split(' / ').map((s) => s.trim().split(' ')[0].toUpperCase())
      for (const [side, sym] of [['base_token', bs], ['quote_token', qs]]) {
        if (sym !== key) continue
        const mint = mintOf(rel[side]?.data?.id)
        if (!mint || list?.has(mint)) continue
        const f = found.get(mint) || { mint, pools: 0, liquidity_usd: 0 }
        f.pools++; f.liquidity_usd += Number(a.reserve_in_usd) || 0
        found.set(mint, f)
      }
    }
    const value = { ok: true, symbol: key, official_mints: [...(list?.values() || [])].filter((e) => String(e.symbol).toUpperCase() === key).map((e) => e.mint), lookalikes: [...found.values()].sort((a, b) => b.liquidity_usd - a.liquidity_usd), source: 'geckoterminal', checked_at: new Date(now()).toISOString() }
    lookalikeCache.set(key, { at: now(), value })
    while (lookalikeCache.size > 500) lookalikeCache.delete(lookalikeCache.keys().next().value)
    return value
  }

  return { refresh, lookalikes, board: () => board }
}
