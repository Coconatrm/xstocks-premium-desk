// apps/solana-premium-desk/lib/premium.mjs: the premium of one stock token in its Solana pools, and the risk that
// stands next to it.
//
// Pure: no fetching, no clock of its own (the caller passes `nowMs`). Inputs are what the other modules read:
// pool rows (pools.mjs, from CoinGecko onchain), the mint's facts (solana-mint.mjs, from the chain), the issuer's entry
// (backed.mjs) and a reference price for the share (reference.mjs).
//
// premium = pool price of one token / (share price x multiplier) - 1
//
// ⚠ THE MULTIPLIER. One xStock stands for `multiplier` shares (Token-2022 scaledUiAmountConfig; dividends move it).
// Whether a pool price is per raw token or per displayed (scaled) token decides whether it is applied. PRICE_BASIS
// records which one the desk assumes, and it was settled by measurement, not by guess: see the note at the constant.
//
// ⚠ A HELD REFERENCE IS SHOWN, NOT HIDDEN. When the US market is closed the share price is Friday's (or last night's)
// close while the token trades on. The premium is still computed, because how far the pool drifts from the held price
// is what a weekend buyer pays, but the row says the reference is held and since when, in red.
//
// No row here is advice. Flags describe what the data cannot vouch for; they never say "buy".

export const MIN_POOL_LIQUIDITY_USD = 10_000
export const THIN_POOL_USD = 50_000
export const REFERENCE_FRESH_S = 15 * 60
export const POOLS_DISAGREE_PCT = 2
// 'raw': CoinGecko prices one raw token (one raw token = `multiplier` shares), so fair = share x multiplier.
// 'scaled': CoinGecko prices the displayed amount, so fair = share. See README "Numbers we checked".
export const PRICE_BASIS = 'raw'

const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d)

/** The multiplier in force at nowS: the announced one once its time has passed. */
export function multiplierAt (facts, nowS) {
  if (!facts) return 1
  if (facts.next_multiplier_at && nowS >= facts.next_multiplier_at && facts.next_multiplier) return facts.next_multiplier
  return facts.multiplier || 1
}

export function premiumPct (poolPriceUsd, sharePrice, multiplier, basis = PRICE_BASIS) {
  if (!(poolPriceUsd > 0) || !(sharePrice > 0)) return null
  const fair = basis === 'raw' ? sharePrice * (multiplier || 1) : sharePrice
  return (poolPriceUsd / fair - 1) * 100
}

/**
 * @param {object} a
 * @param {{mint:string,symbol:string,ticker:string}} a.token
 * @param {object|null} a.issuer   backed.mjs entry, or null when the mint is not on the issuer's list
 * @param {object|null} a.facts    solana-mint.mjs facts
 * @param {Array} a.pools          pools.mjs rows, any order
 * @param {{price:number, as_of:number, source:string}|null} a.reference  as_of in unix seconds
 * @param {{session:string, reason:string}} a.session  market-session.mjs answer for nowMs
 * @param {{value:number|null, reason:string|null}|null} a.issuerMultiplier  reference.mjs parseMultiplier; when given it
 *   is the multiplier used, and the chain's is a cross-check
 * @param {number} a.nowMs
 */
export function evaluate ({ token, issuer, facts, pools, reference, session, issuerMultiplier = null, nowMs }) {
  const nowS = nowMs / 1000
  const flags = []
  const flag = (code, level, text) => flags.push({ code, level, text })
  const chainM = multiplierAt(facts, nowS)
  let m = chainM
  let multiplierChangeFlagged = false
  if (issuerMultiplier) {
    m = issuerMultiplier.value
    if (m == null) flag('no_multiplier', 'red', `The issuer gives no usable multiplier (${issuerMultiplier.reason}): no premium.`)
    else if (facts && Math.abs(m - chainM) > 1e-9 * Math.max(1, m)) {
      const issuerPendingExplains = issuerMultiplier.pending?.at_ms > nowMs && Math.abs(issuerMultiplier.pending.value - chainM) <= 1e-9 * Math.max(1, chainM)
      const chainPendingExplains = facts.next_multiplier_at > nowS && Math.abs(facts.next_multiplier - m) <= 1e-9 * Math.max(1, m)
      if (issuerPendingExplains) {
        m = chainM
        flag('multiplier_change_pending', 'amber', 'The issuer and mint differ because an announced multiplier change has not taken effect yet.')
        multiplierChangeFlagged = true
      } else if (chainPendingExplains) {
        m = null
        flag('multiplier_change_pending', 'amber', 'The issuer and mint differ because an announced multiplier change has not taken effect yet: no premium.')
        multiplierChangeFlagged = true
      } else {
        m = null
        flag('multiplier_mismatch', 'red', `The issuer and on-chain multipliers disagree with no pending change that explains it: no premium.`)
      }
    }
  }

  if (!issuer) flag('not_on_issuer_list', 'red', 'This mint is not on the issuer\'s published list. Treat it as a different token.')
  if (issuer?.halted) flag('issuer_halted', 'red', 'The issuer reports trading halted for this token.')
  if (issuer && issuer.halted == null) flag('issuer_status_unknown', 'amber', 'The issuer did not publish whether trading is halted for this token.')
  if (!facts) flag('mint_unknown', 'red', 'On-chain mint facts are unavailable: no premium.')
  if (facts?.paused) flag('mint_paused', 'red', 'Transfers of this mint are paused on chain.')
  if (!multiplierChangeFlagged && facts?.next_multiplier_at && facts.next_multiplier_at > nowS && facts.next_multiplier !== facts.multiplier) {
    flag('multiplier_change_pending', 'amber', `The multiplier changes from ${facts.multiplier} to ${facts.next_multiplier} at ${new Date(facts.next_multiplier_at * 1000).toISOString()}.`)
  }
  if (facts?.permanent_delegate) flag('permanent_delegate', 'info', 'The issuer holds a permanent delegate: it can move this token out of any account.')

  if (reference?.carried) flag('reference_carried', 'amber', reference.source === 'alpaca_last_close'
    ? `The issuer quotes nothing now; the share price is the last trade of the ${reference.session_date} session (Alpaca).`
    : `The issuer quotes nothing now; the share price is its last quote of the ${reference.session_date} session.`)
  const refAge = reference ? Math.max(0, Math.round(nowS - reference.as_of)) : null
  if (!reference) flag('no_reference', 'red', 'No share price to compare with: no premium.')
  if (session?.session && session.session !== 'regular') {
    flag('market_not_regular', session.session === 'closed' || session.session === 'unknown' ? 'red' : 'amber',
      `US market: ${session.session} (${session.reason}). The share price is held from the last trade; the premium is against that held price.`)
  } else if (reference && refAge > REFERENCE_FRESH_S) {
    const level = refAge > 60 * 60 ? 'red' : 'amber'
    flag('reference_stale', level, `The share price is ${Math.round(refAge / 60)} min old during the regular session.`)
  }

  const canPrice = Boolean(facts && reference && m)
  const rows = (pools || []).map((p) => ({ ...p, premium_pct: p.dollar_pool && canPrice ? round(premiumPct(p.price_usd, reference.price, m), 3) : null }))
  const eligible = rows.filter((p) => p.dollar_pool && p.price_usd > 0 && (p.liquidity_usd || 0) >= MIN_POOL_LIQUIDITY_USD)
    .sort((x, y) => (y.liquidity_usd || 0) - (x.liquidity_usd || 0))
  // The headline is the deepest eligible pool that traded in the last hour: a deep pool nobody trades keeps the price
  // of its last trade, which a real order does not get (audit 14.12: MCDx at -1.39% in an idle pool, -0.03..-0.11% in
  // the pools that trade, +0.03% left after a real $1,000 buy). With no such pool, the deepest is used and flagged.
  const active = eligible.find((p) => p.tx_h1 > 0) || null
  const head = active || eligible[0] || null
  // A pool with no trade in 24 h is flagged pool_inactive below; idle-in-the-hour would only repeat it.
  if (head && !active && head.tx_h24 !== 0) flag('pool_idle', 'amber', 'No deep pool traded in the last hour: the premium is the price of the last trade, not of an order now.')
  if (!head) flag('no_deep_pool', 'red', `No pool against a dollar stable or SOL holds $${MIN_POOL_LIQUIDITY_USD.toLocaleString('en-US')} or more.`)
  else {
    if (head.liquidity_usd < THIN_POOL_USD) flag('thin_pool', 'amber', `The deepest pool holds $${Math.round(head.liquidity_usd).toLocaleString('en-US')}: a large order moves the price.`)
    if (head.tx_h24 === 0) flag('pool_inactive', 'amber', 'No trade in this pool in 24 h: its price is where the last trade left it.')
    // Only pools that traded in 24 h are compared. A pool nobody trades keeps any price at all, and GeckoTerminal still
    // lists its liquidity (14.12: an INTCx/SOL pool listed with ~$98k, no trade in 24 h, priced 800x the share), so
    // counting it would flag every token that has one dead pool, by a number that means nothing.
    const prem = eligible.filter((p) => p === head || p.tx_h24 !== 0).map((p) => p.premium_pct).filter((x) => x != null)
    if (prem.length > 1 && Math.max(...prem) - Math.min(...prem) > POOLS_DISAGREE_PCT) {
      flag('pools_disagree', 'amber', `The deep pools disagree by ${round(Math.max(...prem) - Math.min(...prem), 2)} points.`)
    }
  }

  return {
    mint: token.mint,
    symbol: token.symbol,
    ticker: token.ticker,
    multiplier: m,
    price_basis: PRICE_BASIS,
    reference: reference ? { price: reference.price, age_s: refAge, source: reference.source, carried: Boolean(reference.carried) } : null,
    session: session || null,
    headline: head ? { pool: head.pool, dex: head.dex, price_usd: head.price_usd, liquidity_usd: head.liquidity_usd, premium_pct: head.premium_pct, tx_h1: head.tx_h1, tx_h24: head.tx_h24 } : null,
    pools: rows,
    flags,
    worst: flags.some((f) => f.level === 'red') ? 'red' : flags.some((f) => f.level === 'amber') ? 'amber' : 'ok',
  }
}
