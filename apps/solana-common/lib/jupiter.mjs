const BASE58_ADDRESS = /^[123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz]{32,44}$/
const POSITIVE_INTEGER = /^[1-9]\d*$/
const U64_MAX = 18_446_744_073_709_551_615n

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function cleanBaseUrl(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new TypeError('baseUrl must be https')
  }
  if (parsed.protocol !== 'https:') throw new TypeError('baseUrl must be https')
  return parsed.toString().replace(/\/+$/, '')
}

function isAddress(value) {
  return typeof value === 'string' && BASE58_ADDRESS.test(value)
}

function scrub(value, secrets) {
  const configured = (Array.isArray(secrets) ? secrets : [secrets])
    .filter((secret) => typeof secret === 'string' && secret.length > 0)
  if (typeof value === 'string') {
    return configured.reduce((text, secret) => text.split(secret).join('[redacted]'), value)
  }
  if (Array.isArray(value)) return value.map((item) => scrub(item, configured))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, configured)]))
  }
  return value
}

export function maskSecrets(text, secrets = []) {
  return scrub(String(text), secrets)
}

function errorDetail(error, secrets) {
  return maskSecrets(error instanceof Error ? error.message : String(error), secrets)
}

async function readBody(response) {
  let text
  try {
    text = await response.text()
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function mentionsNoRoute(body) {
  const codes = ['COULD_NOT_FIND_ANY_ROUTE', 'NO_ROUTES_FOUND']
  if (codes.includes(body?.errorCode)) return true
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '')
  return codes.some((code) => new RegExp(`(^|[^A-Z0-9_])${code}([^A-Z0-9_]|$)`).test(text))
}

function httpFailure(status, body, secret) {
  const error = (status === 400 || status === 404) && mentionsNoRoute(body)
    ? 'no_route'
    : `http_${status}`
  return { ok: false, error, detail: scrub(body, secret) }
}

async function fetchWithPolicy({ fetchImpl, url, options, timeoutMs, sleepImpl, secret, signal }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) return { ok: false, error: 'aborted', detail: 'Request aborted' }
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      const response = await fetchImpl(url, { ...options, signal: requestSignal })
      const body = await readBody(response)
      clearTimeout(timer)
      if (response.ok) return { ok: true, body }

      const retryable = response.status === 429 || response.status >= 500
      if (retryable && attempt === 0) {
        if (signal?.aborted) return { ok: false, error: 'aborted', detail: 'Request aborted' }
        await sleepImpl(0)
        if (signal?.aborted) return { ok: false, error: 'aborted', detail: 'Request aborted' }
        continue
      }
      return httpFailure(response.status, body, secret)
    } catch (error) {
      if (signal?.aborted) return { ok: false, error: 'aborted', detail: 'Request aborted' }
      if (timedOut || error?.name === 'AbortError') {
        return { ok: false, error: 'timeout', detail: 'Request timed out' }
      }
      return { ok: false, error: 'network', detail: errorDetail(error, secret) }
    } finally {
      clearTimeout(timer)
    }
  }
}

function validateQuoteInput({ inputMint, outputMint, amount, slippageBps }) {
  if (!isAddress(inputMint)) return 'inputMint must be a base58 address of 32 to 44 characters'
  if (!isAddress(outputMint)) return 'outputMint must be a base58 address of 32 to 44 characters'
  if (inputMint === outputMint) return 'inputMint and outputMint must differ'
  if (typeof amount !== 'string' || !POSITIVE_INTEGER.test(amount)) return 'amount must be a positive integer string'
  if (amount.length > 20) return 'amount must contain at most 20 digits'
  if (BigInt(amount) > U64_MAX) return 'amount must fit in u64'
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000) return 'slippageBps must be an integer from 0 to 5000'
  return null
}

function parseQuoteResponse(body, request, now) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'bad_response', detail: 'Response must be an object' }
  if (!POSITIVE_INTEGER.test(body.inAmount ?? '')) return { ok: false, error: 'bad_response', detail: 'inAmount must be a positive integer string' }
  if (!POSITIVE_INTEGER.test(body.outAmount ?? '')) return { ok: false, error: 'bad_response', detail: 'outAmount must be a positive integer string' }
  if (!POSITIVE_INTEGER.test(body.otherAmountThreshold ?? '') || BigInt(body.otherAmountThreshold) > BigInt(body.outAmount)) {
    return { ok: false, error: 'bad_response', detail: 'otherAmountThreshold must be a positive integer string not greater than outAmount' }
  }
  if (body.inputMint !== request.inputMint || body.outputMint !== request.outputMint) {
    return { ok: false, error: 'bad_response', detail: 'Response mints do not match the request' }
  }
  if (!Array.isArray(body.routePlan) || body.routePlan.length === 0) {
    return { ok: false, error: 'bad_response', detail: 'routePlan must be a non-empty array' }
  }

  return {
    ok: true,
    source: 'jupiter',
    fetched_at: new Date(now()).toISOString(),
    in_mint: body.inputMint,
    out_mint: body.outputMint,
    in_amount: body.inAmount,
    out_amount: body.outAmount,
    min_out: body.otherAmountThreshold,
    slippage_bps: request.slippageBps,
    price_impact_pct_raw: body.priceImpactPct,
    route: body.routePlan.map((step) => ({
      label: step?.swapInfo?.label,
      amm_key: step?.swapInfo?.ammKey,
      in_mint: step?.swapInfo?.inputMint,
      out_mint: step?.swapInfo?.outputMint,
      percent: step?.percent
    })),
    context_slot: body.contextSlot,
    raw: body
  }
}

export function createJupiter({
  fetchImpl = fetch,
  env = process.env,
  now = Date.now,
  baseUrl,
  timeoutMs = 8000,
  sleepImpl = defaultSleep
} = {}) {
  const apiUrl = cleanBaseUrl(baseUrl ?? env.JUPITER_API_URL ?? 'https://lite-api.jup.ag/swap/v1')
  const apiKey = env.JUPITER_API_KEY
  const headers = apiKey ? { 'x-api-key': apiKey } : {}

  async function quote({ inputMint, outputMint, amount, slippageBps = 50, signal } = {}) {
    const request = { inputMint, outputMint, amount, slippageBps }
    const invalid = validateQuoteInput(request)
    if (invalid) return { ok: false, error: 'bad_input', detail: invalid }

    const query = new URLSearchParams({
      inputMint,
      outputMint,
      amount,
      slippageBps: String(slippageBps),
      swapMode: 'ExactIn'
    })
    const result = await fetchWithPolicy({
      fetchImpl,
      url: `${apiUrl}/quote?${query}`,
      options: { method: 'GET', headers },
      timeoutMs,
      sleepImpl,
      secret: apiKey,
      signal
    })
    if (!result.ok) return result
    return parseQuoteResponse(result.body, request, now)
  }

  async function buildSwap({ quote: quoteResult, userPublicKey, signal } = {}) {
    if (!quoteResult?.ok || quoteResult.source !== 'jupiter' || !quoteResult.raw) {
      return { ok: false, error: 'bad_input', detail: 'quote must be a successful Jupiter quote result' }
    }
    if (!isAddress(userPublicKey)) {
      return { ok: false, error: 'bad_input', detail: 'userPublicKey must be a base58 address of 32 to 44 characters' }
    }

    const result = await fetchWithPolicy({
      fetchImpl,
      url: `${apiUrl}/swap`,
      options: {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({
          quoteResponse: quoteResult.raw,
          userPublicKey,
          wrapAndUnwrapSol: true,
          dynamicComputeUnitLimit: true
        })
      },
      timeoutMs,
      sleepImpl,
      secret: apiKey,
      signal
    })
    if (!result.ok) return result
    if (!result.body || typeof result.body.swapTransaction !== 'string' || result.body.swapTransaction.length === 0) {
      return { ok: false, error: 'bad_response', detail: 'swapTransaction must be a non-empty string' }
    }
    return {
      ok: true,
      tx_base64: result.body.swapTransaction,
      last_valid_block_height: result.body.lastValidBlockHeight
    }
  }

  return { quote, buildSwap }
}

export async function simulate({ txBase64, rpcUrl, fetchImpl = fetch, timeoutMs = 8000, secrets = [], signal } = {}) {
  if (typeof txBase64 !== 'string' || txBase64.length === 0) {
    return { ok: false, error: 'bad_input', detail: 'txBase64 must be a non-empty string' }
  }
  let parsedRpcUrl
  try {
    parsedRpcUrl = new URL(rpcUrl)
  } catch {
    return { ok: false, error: 'bad_input', detail: 'rpcUrl must be https' }
  }
  if (parsedRpcUrl.protocol !== 'https:') {
    return { ok: false, error: 'bad_input', detail: 'rpcUrl must be https' }
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const response = await fetchImpl(parsedRpcUrl.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'simulateTransaction',
        params: [txBase64, {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: 'processed'
        }]
      }),
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    })
    const body = await readBody(response)
    clearTimeout(timer)
    if (!response.ok) return httpFailure(response.status, body, secrets)
    if (body?.error != null) {
      return {
        ok: false,
        error: 'rpc_error',
        code: body.error?.code ?? null,
        detail: scrub(body.error?.message ?? 'RPC error', secrets)
      }
    }
    const value = body?.result?.value
    if (!value || !Object.hasOwn(value, 'err')) {
      return { ok: false, error: 'bad_response', detail: 'RPC response is missing result.value' }
    }
    const logs = Array.isArray(value.logs) ? value.logs : []
    return {
      ok: true,
      would_succeed: value.err === null,
      err: value.err,
      units_consumed: value.unitsConsumed,
      logs_tail: logs.slice(-10)
    }
  } catch (error) {
    if (timedOut || error?.name === 'AbortError') return { ok: false, error: 'timeout', detail: 'Request timed out' }
    return { ok: false, error: 'network', detail: errorDetail(error, secrets) }
  } finally {
    clearTimeout(timer)
  }
}

function validateDecimals(decimals) {
  if (!Number.isInteger(decimals) || decimals < 0) throw new RangeError('decimals must be a non-negative integer')
}

export function toRawAmount(ui, decimals) {
  validateDecimals(decimals)
  if (typeof ui !== 'string' || !/^\d+(?:\.\d+)?$/.test(ui)) throw new TypeError('ui must be a non-negative decimal string')
  const [whole, fraction = ''] = ui.split('.')
  if (fraction.length > decimals) throw new RangeError('ui has too many fraction digits')
  const scale = 10n ** BigInt(decimals)
  const fractionRaw = fraction.padEnd(decimals, '0') || '0'
  return (BigInt(whole) * scale + BigInt(fractionRaw)).toString()
}

export function fromRawAmount(raw, decimals) {
  validateDecimals(decimals)
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new TypeError('raw must be a non-negative integer string')
  const value = BigInt(raw)
  if (decimals === 0) return value.toString()
  const scale = 10n ** BigInt(decimals)
  const whole = value / scale
  const fraction = (value % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

export function executionPriceUsd({ quote, side, inDecimals, outDecimals, quoteSideUsdPrice = 1 } = {}) {
  const inAmount = quote?.in_amount
  const outAmount = quote?.out_amount
  if (!POSITIVE_INTEGER.test(inAmount ?? '') || !POSITIVE_INTEGER.test(outAmount ?? '')) return null
  if (!Number.isInteger(inDecimals) || inDecimals < 0 || !Number.isInteger(outDecimals) || outDecimals < 0) return null
  if (typeof quoteSideUsdPrice !== 'number' || !Number.isFinite(quoteSideUsdPrice) || quoteSideUsdPrice <= 0) return null

  const decimalFactor = 10 ** (outDecimals - inDecimals)
  if (side === 'buy') return (Number(inAmount) / Number(outAmount)) * decimalFactor * quoteSideUsdPrice
  if (side === 'sell') return (Number(outAmount) / Number(inAmount)) / decimalFactor * quoteSideUsdPrice
  return null
}
