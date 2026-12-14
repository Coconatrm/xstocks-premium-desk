// apps/solana-premium-desk/lib/solana-mint.mjs: what a stock token's mint account on Solana says about itself.
//
// xStocks are Token-2022 mints. Three of their extensions change how a premium must be read, and only the chain can
// say what they hold right now:
//   scaledUiAmountConfig  the corporate-action multiplier: one raw token stands for `multiplier` shares. A dividend or a
//                         split moves it, and `newMultiplier` + `newMultiplierEffectiveTimestamp` announce the next one.
//                         A premium that ignores it is wrong by exactly the multiplier.
//   pausableConfig        the issuer can pause every transfer; a paused mint cannot be sold whatever its pool says.
//   permanentDelegate     the issuer can move tokens out of any account (shown as a disclosure, not as a fault).
//
// Read through getMultipleAccounts with jsonParsed encoding, 100 mints a call. SOLANA_RPC_URL replaces the public
// endpoint (a keyed provider); the URL is never logged.

export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com'
const TIMEOUT_MS = 10_000
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null }

/** jsonParsed mint info -> the facts the desk uses. */
export function mintFacts (value) {
  const info = value?.data?.parsed?.info
  if (!info) return null
  const ext = new Map((Array.isArray(info.extensions) ? info.extensions : []).map((e) => [e.extension, e.state || {}]))
  const scaled = ext.get('scaledUiAmountConfig')
  const pausable = ext.get('pausableConfig')
  const delegate = ext.get('permanentDelegate')
  const meta = ext.get('tokenMetadata')
  return {
    program: value.owner === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' ? 'token-2022' : 'token',
    decimals: num(info.decimals),
    supply: info.supply ?? null,
    mint_authority: typeof info.mintAuthority === 'string' ? info.mintAuthority : null,
    freeze_authority: typeof info.freezeAuthority === 'string' ? info.freezeAuthority : null,
    multiplier: scaled ? num(scaled.multiplier) : 1,
    multiplier_source: scaled ? 'scaledUiAmountConfig' : 'none',
    next_multiplier: scaled ? num(scaled.newMultiplier) : null,
    next_multiplier_at: scaled && num(scaled.newMultiplierEffectiveTimestamp) ? num(scaled.newMultiplierEffectiveTimestamp) : null,
    paused: pausable ? Boolean(pausable.paused) : false,
    permanent_delegate: delegate?.delegate ?? null,
    meta_symbol: typeof meta?.symbol === 'string' ? meta.symbol : null,
    meta_name: typeof meta?.name === 'string' ? meta.name : null,
  }
}

export function createSolana ({ fetchImpl = fetch, env = process.env } = {}) {
  const url = typeof env.SOLANA_RPC_URL === 'string' && env.SOLANA_RPC_URL.trim() ? env.SOLANA_RPC_URL.trim() : PUBLIC_RPC
  const rpc = async (method, params, { signal } = {}) => {
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS)
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: requestSignal })
    if (!r.ok) throw new Error(`solana rpc answered ${r.status}`)
    const j = await r.json()
    if (j.error) throw new Error(`solana rpc: ${String(j.error.message || j.error.code).slice(0, 120)}`)
    return j.result
  }
  return {
    rpc,
    /** Map mint -> facts (null for a mint the chain does not know). */
    async mints (mints, options) {
      const out = new Map()
      for (let i = 0; i < mints.length; i += 100) {
        const chunk = mints.slice(i, i + 100)
        const res = await rpc('getMultipleAccounts', [chunk, { encoding: 'jsonParsed' }], options)
        chunk.forEach((m, k) => out.set(m, mintFacts(res?.value?.[k])))
      }
      return out
    },
  }
}
