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
// Read through getMultipleAccounts with jsonParsed encoding. SOLANA_RPC_URL replaces the public endpoint (a keyed
// provider); the URL is never logged. When an endpoint fails, the read moves to the next free public one, operators
// alternating, each asked in batches it accepts. Checked from the server 14.12 with the desk's own 60-mint read: the
// Solana Foundation and Pocket Network take 60 accounts a call, PublicNode 10; Ankr, dRPC, OnFinality, Blast, BlockPI,
// 1RPC and the Alchemy demo key want a key or refuse. SOLANA_RPC_RESERVE_URL, a keyed endpoint of our own, is asked
// last. SOLANA_RPC_FALLBACK=off keeps the first endpoint only.

export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com'
export const FALLBACK_RPCS = Object.freeze([
  { url: 'https://solana.api.pocket.network', label: 'pocket', batch: 100 },
  { url: 'https://solana-rpc.publicnode.com', label: 'publicnode', batch: 10 },
  { url: 'https://api.mainnet.solana.com', label: 'solana-public-2', batch: 100 },
  { url: 'https://solana.publicnode.com', label: 'publicnode-2', batch: 10 },
])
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
  const setting = (name) => typeof env[name] === 'string' && env[name].trim() ? env[name].trim() : null
  const keyed = setting('SOLANA_RPC_URL')
  const reserve = setting('SOLANA_RPC_RESERVE_URL')
  const fallback = env.SOLANA_RPC_FALLBACK !== 'off'
  const endpoints = [
    { url: keyed || PUBLIC_RPC, label: keyed ? 'configured' : 'solana-public', batch: 100 },
    // A keyed first endpoint is followed by the public one it replaced, then the other operators.
    ...(fallback && keyed ? [{ url: PUBLIC_RPC, label: 'solana-public', batch: 100 }] : []),
    ...(fallback ? FALLBACK_RPCS : []),
    ...(fallback && reserve ? [{ url: reserve, label: 'reserve', batch: 100 }] : []),
  ]
  const call = async (endpoint, method, params, { signal } = {}) => {
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS)
    const r = await fetchImpl(endpoint.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: requestSignal })
    if (!r.ok) throw new Error(`solana rpc (${endpoint.label}) answered ${r.status}`)
    const j = await r.json()
    if (j.error) throw new Error(`solana rpc (${endpoint.label}): ${String(j.error.message || j.error.code).slice(0, 120)}`)
    return j.result
  }
  // Each endpoint in turn; the error of the last one is thrown when none answers. The caller's own abort stops the walk.
  async function eachEndpoint (work, signal) {
    let lastError = null
    for (const endpoint of endpoints) {
      if (signal?.aborted) break
      try { const value = await work(endpoint); api.last_endpoint = endpoint.label; return value } catch (e) { lastError = e }
    }
    throw lastError || new Error('solana rpc: aborted')
  }
  const api = {
    last_endpoint: null,
    rpc: (method, params, options = {}) => eachEndpoint((endpoint) => call(endpoint, method, params, options), options.signal),
    /** Map mint -> facts (null for a mint the chain does not know). */
    mints: (mints, options = {}) => eachEndpoint(async (endpoint) => {
      const out = new Map()
      for (let i = 0; i < mints.length; i += endpoint.batch) {
        const chunk = mints.slice(i, i + endpoint.batch)
        const res = await call(endpoint, 'getMultipleAccounts', [chunk, { encoding: 'jsonParsed' }], options)
        chunk.forEach((m, k) => out.set(m, mintFacts(res?.value?.[k])))
      }
      return out
    }, options.signal),
  }
  return api
}
