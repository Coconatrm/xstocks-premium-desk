// apps/solana-premium-desk/lib/pools.mjs: CoinGecko onchain pool answers (network `solana`) into the desk's pool rows.
//
// Pure. A pool is priced for OUR token whichever side it sits on: base side -> base_token_price_usd, quote side ->
// quote_token_price_usd. The other side's mint is kept so a pool against another stock token (TSLAx / SPYx) is not
// mistaken for a dollar pool: only pools whose other side is a dollar stable or SOL count toward a premium, because a
// pool against another stock token prices one stock in the other, and its "USD price" is borrowed from that token.

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null }
// "solana_<mint>" -> "<mint>"
export const mintOf = (id) => { const m = /^solana_(.+)$/.exec(String(id || '')); return m ? m[1] : null }

// The other sides a premium may be read against. Mints from the issuers' and Solana's own published addresses.
export const REFERENCE_SIDES = Object.freeze({
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  So11111111111111111111111111111111111111112: 'SOL',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: 'USD1',
})

/** One CoinGecko pool object -> a row for `mint`, or null when the pool does not hold that mint. */
export function poolRow (p, mint) {
  const a = p?.attributes || {}, rel = p?.relationships || {}
  const base = mintOf(rel.base_token?.data?.id), quote = mintOf(rel.quote_token?.data?.id)
  if (base !== mint && quote !== mint) return null
  const ours = base === mint ? 'base' : 'quote'
  const other = ours === 'base' ? quote : base
  const tx = (w) => { const t = a.transactions?.[w]; return t ? (num(t.buys) || 0) + (num(t.sells) || 0) : null }
  return {
    pool: typeof a.address === 'string' ? a.address : null,
    name: typeof a.name === 'string' ? a.name : null,
    dex: typeof rel.dex?.data?.id === 'string' ? rel.dex.data.id : null,
    side: ours,
    other_mint: other,
    other_symbol: REFERENCE_SIDES[other] || null,
    dollar_pool: Boolean(REFERENCE_SIDES[other]),
    price_usd: num(ours === 'base' ? a.base_token_price_usd : a.quote_token_price_usd),
    liquidity_usd: num(a.reserve_in_usd),
    volume_h24_usd: num(a.volume_usd?.h24),
    tx_h1: tx('h1'),
    tx_h24: tx('h24'),
    created_at: typeof a.pool_created_at === 'string' ? a.pool_created_at : null,
  }
}

/** Every row of a pools answer that holds `mint`, deepest first. */
export function poolRows (body, mint) {
  const rows = (Array.isArray(body?.data) ? body.data : []).map((p) => poolRow(p, mint)).filter(Boolean)
  return rows.sort((x, y) => (y.liquidity_usd || 0) - (x.liquidity_usd || 0))
}
