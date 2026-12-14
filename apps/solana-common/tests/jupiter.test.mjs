// apps/solana-common/tests/jupiter.test.mjs: Jupiter quote helpers with fake fetch only.
//
// Run: node apps/solana-common/tests/jupiter.test.mjs

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createJupiter, simulate, toRawAmount, fromRawAmount, executionPriceUsd, maskSecrets } from '../lib/jupiter.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const l = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(l); console.log(l)
}

const INPUT_MINT = 'So11111111111111111111111111111111111111112'
const OUTPUT_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const USER = '7YttLkHDoNGL2p2yJnq8ZqvQwKQ6qVg6zQyP8xJY7QWm'
const rawQuote = () => ({
  inputMint: INPUT_MINT,
  outputMint: OUTPUT_MINT,
  inAmount: '12500000',
  outAmount: '2500000000',
  otherAmountThreshold: '2475000000',
  priceImpactPct: '0.00125',
  routePlan: [{
    swapInfo: { label: 'Test AMM', ammKey: USER, inputMint: INPUT_MINT, outputMint: OUTPUT_MINT },
    percent: 100
  }],
  contextSlot: 123456
})
const response = (status, body) => {
  let consumed = false
  const consume = () => {
    if (consumed) throw new TypeError('Body is unusable')
    consumed = true
  }
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      consume()
      if (typeof body === 'string') throw new SyntaxError('Unexpected token')
      return body
    },
    async text() {
      consume()
      return typeof body === 'string' ? body : JSON.stringify(body)
    }
  }
}
const stalledResponse = (signal) => ({
  ok: true,
  status: 200,
  text: async () => new Promise((_resolve, reject) => {
    const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
})
const quoteArgs = { inputMint: INPUT_MINT, outputMint: OUTPUT_MINT, amount: '12500000', slippageBps: 75 }

console.log('quote parsing and validation')
{
  let seenUrl
  const jupiter = createJupiter({
    fetchImpl: async (url) => { seenUrl = url; return response(200, rawQuote()) },
    env: {},
    now: () => 1_700_000_000_000,
    baseUrl: 'https://test.invalid/swap/v1'
  })
  const result = await jupiter.quote(quoteArgs)
  check('success parse', result.ok && result.source === 'jupiter' && result.fetched_at === '2023-11-14T22:13:20.000Z' && result.in_amount === '12500000' && result.min_out === '2475000000')
  check('route parse', result.route[0].label === 'Test AMM' && result.route[0].amm_key === USER && result.route[0].percent === 100)
  check('quote URL includes ExactIn parameters', seenUrl === 'https://test.invalid/swap/v1/quote?inputMint=' + INPUT_MINT + '&outputMint=' + OUTPUT_MINT + '&amount=12500000&slippageBps=75&swapMode=ExactIn', seenUrl)
}
{
  let calls = 0
  const jupiter = createJupiter({ fetchImpl: async () => { calls++; return response(200, rawQuote()) }, env: {} })
  const result = await jupiter.quote({ ...quoteArgs, amount: '0' })
  check('bad input never fetches', result.error === 'bad_input' && calls === 0)
}
{
  let calls = 0
  const rejects = ['http://test.invalid', 'data:text/plain,test', 'file:///tmp/test'].every((baseUrl) => {
    try {
      createJupiter({ baseUrl, fetchImpl: async () => { calls++ }, env: {} })
      return false
    } catch (error) {
      return error instanceof TypeError
    }
  })
  check('createJupiter rejects non-https base URLs without fetching', rejects && calls === 0)
}
{
  const body = rawQuote(); body.inputMint = USER
  const result = await createJupiter({ fetchImpl: async () => response(200, body), env: {} }).quote(quoteArgs)
  check('mismatched response mints are rejected', result.error === 'bad_response')
}
{
  const body = rawQuote(); body.routePlan = []
  const result = await createJupiter({ fetchImpl: async () => response(200, body), env: {} }).quote(quoteArgs)
  check('empty routePlan is rejected', result.error === 'bad_response')
}
{
  const result = await createJupiter({ fetchImpl: async () => response(400, { errorCode: 'COULD_NOT_FIND_ANY_ROUTE' }), env: {} }).quote(quoteArgs)
  check('no-route 400 is classified', result.error === 'no_route')
}
{
  const plainTextResponse = response(404, 'NO_ROUTES_FOUND')
  const result = await createJupiter({ fetchImpl: async () => plainTextResponse, env: {} }).quote(quoteArgs)
  let secondReadFailed = false
  try { await plainTextResponse.text() } catch { secondReadFailed = true }
  check('no-route body text is classified after one body read', result.error === 'no_route' && secondReadFailed)
}
{
  const result = await createJupiter({ fetchImpl: async () => response(400, { error: 'invalid routePlan' }), env: {} }).quote(quoteArgs)
  check('ordinary route text remains an HTTP error', result.error === 'http_400')
}
{
  for (const [label, threshold] of [['zero', '0'], ['non-integer', '1.5'], ['over outAmount', '2500000001']]) {
    const body = rawQuote(); body.otherAmountThreshold = threshold
    const result = await createJupiter({ fetchImpl: async () => response(200, body), env: {} }).quote(quoteArgs)
    check(label + ' min_out is rejected', result.error === 'bad_response')
  }
}

console.log('retry, timeout, and key handling')
check('maskSecrets masks every supplied secret', maskSecrets('first-key and second-key', ['first-key', 'second-key']) === '[redacted] and [redacted]')
{
  let calls = 0, sleeps = 0
  const result = await createJupiter({
    fetchImpl: async () => (++calls === 1 ? response(500, { error: 'temporary' }) : response(200, rawQuote())),
    sleepImpl: async () => { sleeps++ },
    env: {}
  }).quote(quoteArgs)
  check('500 then 200 succeeds after one retry', result.ok && calls === 2 && sleeps === 1)
}
{
  let calls = 0
  const result = await createJupiter({
    fetchImpl: async () => { calls++; return response(500, { error: 'still down' }) },
    sleepImpl: async () => {},
    env: {}
  }).quote(quoteArgs)
  check('500 twice returns http_500', result.error === 'http_500' && calls === 2)
}
{
  let calls = 0, sleeps = 0
  const controller = new AbortController()
  controller.abort()
  const result = await createJupiter({ fetchImpl: async () => { calls++; return response(200, rawQuote()) }, sleepImpl: async () => { sleeps++ }, env: {} }).quote({ ...quoteArgs, signal: controller.signal })
  check('an already aborted Jupiter request does not fetch or sleep', result.error === 'aborted' && calls === 0 && sleeps === 0)
}
{
  let calls = 0, sleeps = 0
  const controller = new AbortController()
  const result = await createJupiter({
    fetchImpl: async () => { calls++; controller.abort(); return response(500, { error: 'temporary' }) },
    sleepImpl: async () => { sleeps++ },
    env: {}
  }).quote({ ...quoteArgs, signal: controller.signal })
  check('an abort between Jupiter retries skips retry and sleep', result.error === 'aborted' && calls === 1 && sleeps === 0)
}
{
  const result = await createJupiter({
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }),
    timeoutMs: 5,
    env: {}
  }).quote(quoteArgs)
  check('abort after deadline returns timeout', result.error === 'timeout')
}
{
  const result = await createJupiter({
    fetchImpl: async (_url, options) => stalledResponse(options.signal),
    timeoutMs: 5,
    env: {}
  }).quote(quoteArgs)
  check('quote body stall returns timeout', result.error === 'timeout')
}
{
  const secret = 'test-api-key-value'
  let seenHeaders
  const result = await createJupiter({
    fetchImpl: async (_url, options) => { seenHeaders = options.headers; return response(200, rawQuote()) },
    env: { JUPITER_API_KEY: secret }
  }).quote(quoteArgs)
  check('api key is sent as x-api-key', seenHeaders['x-api-key'] === secret)
  check('api key is absent from result JSON', !JSON.stringify(result).includes(secret))
}

console.log('swap building and simulation')
{
  const raw = rawQuote()
  let post
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/quote?' + new URLSearchParams({ ...quoteArgs, slippageBps: String(quoteArgs.slippageBps), swapMode: 'ExactIn' }))) return response(200, raw)
    post = { url, options, body: JSON.parse(options.body) }
    return response(200, { swapTransaction: 'dGVzdA==', lastValidBlockHeight: 999 })
  }
  const jupiter = createJupiter({ fetchImpl, env: {}, baseUrl: 'https://test.invalid/swap/v1' })
  const quoted = await jupiter.quote(quoteArgs)
  const result = await jupiter.buildSwap({ quote: quoted, userPublicKey: USER })
  check('buildSwap posts raw quote', post.url.endsWith('/swap') && post.options.method === 'POST' && JSON.stringify(post.body.quoteResponse) === JSON.stringify(raw) && post.body.wrapAndUnwrapSol === true && post.body.dynamicComputeUnitLimit === true)
  check('buildSwap returns transaction', result.ok && result.tx_base64 === 'dGVzdA==' && result.last_valid_block_height === 999)
}
{
  const raw = rawQuote()
  const jupiter = createJupiter({
    fetchImpl: async (url, options) => url.includes('/quote?') ? response(200, raw) : stalledResponse(options.signal),
    timeoutMs: 5,
    env: {},
    baseUrl: 'https://test.invalid/swap/v1'
  })
  const quoted = await jupiter.quote(quoteArgs)
  const result = await jupiter.buildSwap({ quote: quoted, userPublicKey: USER })
  check('buildSwap body stall returns timeout', result.error === 'timeout')
}
{
  let request
  const result = await simulate({
    txBase64: 'dGVzdA==',
    rpcUrl: 'https://rpc.invalid',
    fetchImpl: async (_url, options) => {
      request = JSON.parse(options.body)
      return response(200, { result: { value: { err: null, unitsConsumed: 1234, logs: Array.from({ length: 12 }, (_, i) => `log ${i}`) } } })
    }
  })
  check('simulate parses successful result', result.ok && result.would_succeed && result.err === null && result.units_consumed === 1234 && result.logs_tail.length === 10 && result.logs_tail[0] === 'log 2')
  check('simulate sends safe RPC options', request.method === 'simulateTransaction' && request.params[1].sigVerify === false && request.params[1].replaceRecentBlockhash === true)
}
{
  const err = { InstructionError: [1, 'Custom'] }
  const result = await simulate({
    txBase64: 'dGVzdA==', rpcUrl: 'https://rpc.invalid',
    fetchImpl: async () => response(200, { result: { value: { err, unitsConsumed: 500, logs: ['failed'] } } })
  })
  check('simulate preserves non-null execution error', result.ok && !result.would_succeed && JSON.stringify(result.err) === JSON.stringify(err))
}
{
  let calls = 0
  const rejected = []
  for (const rpcUrl of ['http://rpc.invalid', 'data:text/plain,test', 'file:///tmp/test']) {
    rejected.push(await simulate({
      txBase64: 'dGVzdA==',
      rpcUrl,
      fetchImpl: async () => { calls++ }
    }))
  }
  check('simulate rejects non-https RPC URLs without fetching', rejected.every((result) => result.error === 'bad_input' && result.detail === 'rpcUrl must be https') && calls === 0)
}
{
  const result = await simulate({
    txBase64: 'dGVzdA==',
    rpcUrl: 'https://rpc.invalid',
    fetchImpl: async (_url, options) => stalledResponse(options.signal),
    timeoutMs: 5
  })
  check('simulate body stall returns timeout', result.error === 'timeout')
}
{
  const first = 'rpc-secret-one'
  const second = 'rpc-secret-two'
  const result = await simulate({
    txBase64: 'dGVzdA==',
    rpcUrl: 'https://rpc.invalid',
    fetchImpl: async () => { throw new Error(`${first} and ${second}`) },
    secrets: [first, second]
  })
  check('simulate masks every supplied secret', !JSON.stringify(result).includes(first) && !JSON.stringify(result).includes(second) && result.detail === '[redacted] and [redacted]')
}
{
  const sourcePath = fileURLToPath(new URL('../lib/jupiter.mjs', import.meta.url))
  const source = await readFile(sourcePath, 'utf8')
  check('source contains no signing or transaction broadcast call', !/\b(send|sign)\w*Transaction\s*\(|\bpartialSign\s*\(|sendRawTransaction|\bsign\w*\s*\(/.test(source))
}

console.log('amount conversion and execution prices')
check('6 decimal amount round trip', fromRawAmount(toRawAmount('12.5', 6), 6) === '12.5' && toRawAmount('12.5', 6) === '12500000')
check('9 decimal amount round trip', fromRawAmount(toRawAmount('0.123456789', 9), 9) === '0.123456789' && toRawAmount('0.123456789', 9) === '123456789')
check('too many decimals are rejected', (() => { try { toRawAmount('1.0000001', 6); return false } catch (error) { return error instanceof RangeError } })())
check('buy execution price', executionPriceUsd({ quote: { in_amount: '12500000', out_amount: '2500000000' }, side: 'buy', inDecimals: 6, outDecimals: 9 }) === 5)
check('sell execution price', executionPriceUsd({ quote: { in_amount: '2500000000', out_amount: '12500000' }, side: 'sell', inDecimals: 9, outDecimals: 6 }) === 5)
check('execution price rejects zero quote-side dollars', executionPriceUsd({ quote: { in_amount: '1', out_amount: '1' }, side: 'buy', inDecimals: 6, outDecimals: 6, quoteSideUsdPrice: 0 }) === null)
check('execution price rejects negative quote-side dollars', executionPriceUsd({ quote: { in_amount: '1', out_amount: '1' }, side: 'sell', inDecimals: 6, outDecimals: 6, quoteSideUsdPrice: -1 }) === null)

console.log('security validation')
{
  let calls = 0
  const result = await createJupiter({ fetchImpl: async () => { calls++; return response(200, rawQuote()) }, env: {} }).quote({ ...quoteArgs, amount: '1'.repeat(21) })
  check('amounts longer than 20 digits are rejected before fetch and BigInt', !result.ok && result.error === 'bad_input' && calls === 0)
}
{
  const secret = 'rpc-secret-value'
  const result = await simulate({
    txBase64: 'ZmFrZQ==',
    rpcUrl: 'https://rpc.invalid',
    secrets: [secret],
    fetchImpl: async () => response(200, { jsonrpc: '2.0', id: 1, error: { code: -32003, message: `failed ${secret}` } })
  })
  check('JSON-RPC errors are mapped with provider code', !result.ok && result.error === 'rpc_error' && result.code === -32003)
  check('JSON-RPC error messages are masked', result.detail === 'failed [redacted]' && !JSON.stringify(result).includes(secret))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const f of failures) console.log(f); process.exit(1) }
