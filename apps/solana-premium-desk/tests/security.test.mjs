import net from 'node:net'
import { once } from 'node:events'
import { createDesk } from '../lib/desk.mjs'
import { createHttpServer } from '../server.mjs'

let passed = 0, failed = 0
const failures = []
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + name); return }
  failed++; const line = '  FAIL ' + name + (detail ? ': ' + detail : ''); failures.push(line); console.log(line)
}

const listen = async (server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}
const close = (server) => new Promise((resolve) => server.close(resolve))
const rawRequest = (port, target) => new Promise((resolve, reject) => {
  const socket = net.createConnection({ host: '127.0.0.1', port }, () => socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`))
  let text = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk) => { text += chunk })
  socket.on('end', () => resolve(text))
  socket.on('error', reject)
})

console.log('desk HTTP limits and request parsing')
{
  const desk = { board: () => ({ rows: [] }), async lookalikes(symbol) { return { ok: true, symbol } } }
  const server = createHttpServer({
    desk,
    backtester: { async run() { return {} } },
    cg: { plan: 'test' },
    jupiter: {},
    now: () => 0,
    env: { DESK_RATE_PER_MIN: '1' }
  })
  const base = await listen(server)
  try {
    const raw = await rawRequest(server.address().port, '//[')
    check('malformed raw request target returns 400', raw.startsWith('HTTP/1.1 400'))
    const html404 = await fetch(base + '/no-such-page', { headers: { accept: 'text/html' } })
    const html404Body = await html404.text()
    check('a mistyped page address from a browser is an HTML 404 with a way home', html404.status === 404 && html404.headers.get('content-type').startsWith('text/html') && html404Body.includes('href="/"') && html404.headers.get('content-security-policy').includes("script-src 'self'"))
    const json404 = await fetch(base + '/no-such-page')
    check('the same address without text/html stays JSON', json404.status === 404 && json404.headers.get('content-type').startsWith('application/json'))
    const api404 = await fetch(base + '/api/no-such', { headers: { accept: 'text/html' } })
    check('an unknown API path stays JSON even from a browser', api404.status === 404 && api404.headers.get('content-type').startsWith('application/json'))
    const first = await fetch(base + '/api/lookalikes?symbol=ABC', { headers: { 'x-forwarded-for': '198.51.100.1' } })
    const second = await fetch(base + '/api/lookalikes?symbol=ABC', { headers: { 'x-forwarded-for': '198.51.100.1' } })
    const limited = await second.json()
    check('first quota-spending request is allowed', first.status === 200)
    check('second request is rate limited with Retry-After', second.status === 429 && second.headers.get('retry-after') === '60' && limited.error === 'rate_limited' && limited.retry_after_s === 60, JSON.stringify(limited))
    check('free board route remains available', (await fetch(base + '/api/board')).status === 200)
    check('desk server applies request and header deadlines', server.requestTimeout === 30_000 && server.headersTimeout === 15_000)
  } finally {
    await close(server)
  }
}

console.log('lookalike cache cap')
{
  let searches = 0
  const cg = {
    plan: 'test',
    async onchain() { searches++; return { ok: true, body: { data: [] } } }
  }
  const officialFetch = async () => new Response(JSON.stringify({ nodes: [], page: { hasNextPage: false } }), { status: 200 })
  const desk = createDesk({ cg, solana: {}, reference: {}, fetchImpl: officialFetch, now: () => 0 })
  for (let index = 0; index <= 500; index++) await desk.lookalikes('S' + index)
  await desk.lookalikes('S0')
  check('lookalike cache evicts the oldest symbol after 500 entries', searches === 502, String(searches))
}

console.log('desk refresh state')
{
  const mint = 'So11111111111111111111111111111111111111112'
  let at = 1_000
  let categoryOk = true
  let issuerOk = true
  let releaseCategory
  let holdCategory = false
  const issuerBody = {
    nodes: [{ symbol: 'TSTx', underlyingSymbol: 'TST', isTradingHalted: false, deployments: [{ network: 'Solana', address: mint }], underlying: { exchange: { mic: 'XNAS' } } }],
    page: { hasNextPage: false }
  }
  const fetchImpl = async () => {
    if (!issuerOk) throw new Error('issuer offline')
    return new Response(JSON.stringify(issuerBody), { status: 200 })
  }
  const cg = {
    plan: 'test',
    async coins(path) {
      if (path.startsWith('/coins/list')) return { ok: true, body: [{ id: 'test-stock', platforms: { solana: mint } }] }
      if (holdCategory) await new Promise((resolve) => { releaseCategory = resolve })
      return categoryOk
        ? { ok: true, body: [{ id: 'test-stock', symbol: 'tstx', name: 'Test Stock', current_price: 100, market_cap: 1, last_updated: new Date(at).toISOString() }] }
        : { ok: false, error: 'category offline' }
    },
    async onchain() { return { ok: true, body: { data: [] } } }
  }
  const desk = createDesk({
    cg,
    solana: { async mints() { return new Map([[mint, { decimals: 6, multiplier: 1, next_multiplier: null, next_multiplier_at: null, paused: false, permanent_delegate: null }]]) } },
    reference: {
      async share() { return { price: 100, as_of: at / 1000, source: 'test' } },
      async multiplier() { return { value: 1, pending: null, reason: null } }
    },
    fetchImpl,
    now: () => at
  })
  const first = await desk.refresh()
  const refreshedAt = first.refreshed_at
  categoryOk = false
  at += 1_000
  const failed = await desk.refresh()
  check('failed refresh preserves rows and refreshed_at and marks stale', failed.stale === true && failed.refreshed_at === refreshedAt && failed.rows.length === 1)

  categoryOk = true
  holdCategory = true
  at += 1_000
  const flightOne = desk.refresh()
  const flightTwo = desk.refresh()
  check('refresh is single-flight', flightOne === flightTwo)
  await Promise.resolve()
  await Promise.resolve()
  releaseCategory()
  await flightOne
  holdCategory = false

  issuerOk = false
  at += 25 * 3600e3
  const staleList = await desk.refresh()
  check('issuer list older than 24 hours makes rows red', staleList.rows[0].worst === 'red' && staleList.rows[0].flags.some((flag) => flag.code === 'issuer_list_stale' && flag.level === 'red'))
}

console.log('unavailable desk sources')
{
  const logs = []
  const desk = createDesk({
    cg: { plan: 'test', async coins() { return { ok: false, error: 'offline' } } },
    solana: {},
    reference: {},
    fetchImpl: async () => { throw new Error('issuer offline') },
    now: () => 0,
    log: (line) => { logs.push(line) }
  })
  const board = await desk.refresh()
  const lookalikes = await desk.lookalikes('TSTx')
  check('a failed first refresh still returns a rows array', board.stale === true && Array.isArray(board.rows))
  check('lookalikes refuses to search without the issuer list', lookalikes.ok === false && lookalikes.error === 'issuer_list_unavailable')

  const thrownDesk = createDesk({
    cg: { plan: 'test', async coins() { throw new Error('provider exploded') } },
    solana: {},
    reference: {},
    fetchImpl: async () => new Response(JSON.stringify({ nodes: [], page: { hasNextPage: false } }), { status: 200 }),
    now: () => 0,
    log: (line) => { logs.push(line) }
  })
  const thrownBoard = await thrownDesk.refresh()
  check('a thrown refresh publishes a fixed error code', thrownBoard.error === 'refresh_failed' && thrownBoard.stale === true)
  check('a thrown refresh logs the exception message through the injected logger', logs.includes('refresh failed: provider exploded'))
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const line of failures) console.log(line); process.exit(1) }
