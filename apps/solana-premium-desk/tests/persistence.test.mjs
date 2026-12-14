// Persisted board startup and replacement tests. No provider network calls.
//
// Run: node apps/solana-premium-desk/tests/persistence.test.mjs

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDesk, THIN_POOLS_TTL_MS } from '../lib/desk.mjs'
import { createQuoteService, loadBoardFile, saveBoardFile } from '../server.mjs'

let passed = 0, failed = 0
const failures = []
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + name); return }
  failed++; const line = '  FAIL ' + name + (detail ? ': ' + detail : ''); failures.push(line); console.log(line)
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const workDir = path.join(HERE, '.persistence-test-data')
const boardFile = path.join(workDir, 'board.json')
fs.mkdirSync(workDir, { recursive: true })

try {
  const nowMs = Date.parse('2027-01-15T12:00:00.000Z')
  const saved = { refreshed_at: '2027-01-15T11:00:00.000Z', stale: false, restored: false, rows: [{ mint: 'So11111111111111111111111111111111111111112' }] }

  console.log('atomic board file')
  saveBoardFile({ boardFile, board: saved })
  check('successful board writes board.json through a removed temporary file', JSON.parse(fs.readFileSync(boardFile, 'utf8')).refreshed_at === saved.refreshed_at && !fs.existsSync(boardFile + '.tmp'))

  console.log('startup restore')
  const restored = loadBoardFile({ boardFile, now: () => nowMs, log: () => {} })
  check('a readable startup board keeps its built time and is marked restored', restored.restored === true && restored.stale === false && restored.refreshed_at === saved.refreshed_at)

  const old = { ...saved, refreshed_at: '2027-01-14T11:59:59.999Z' }
  saveBoardFile({ boardFile, board: old })
  const oldRestored = loadBoardFile({ boardFile, now: () => nowMs, log: () => {} })
  check('a restored board older than 24 hours is still served stale', oldRestored.restored === true && oldRestored.stale === true && oldRestored.rows.length === 1)

  fs.writeFileSync(boardFile, '{broken')
  const logs = []
  const corrupt = loadBoardFile({ boardFile, now: () => nowMs, log: (line) => { logs.push(line) } })
  check('a corrupt board is ignored with one fixed log line', corrupt === null && JSON.stringify(logs) === JSON.stringify(['board restore ignored: invalid board file']))

  console.log('fresh replacement')
  const mint = saved.rows[0].mint
  const issuerBody = {
    nodes: [{ symbol: 'TSTx', underlyingSymbol: 'TST', isTradingHalted: false, deployments: [{ network: 'Solana', address: mint }], underlying: { exchange: { mic: 'XNAS' } } }],
    page: { hasNextPage: false }
  }
  const desk = createDesk({
    initialBoard: { ...saved, restored: true },
    now: () => nowMs,
    fetchImpl: async () => new Response(JSON.stringify(issuerBody), { status: 200 }),
    cg: {
      plan: 'test',
      async coins(route) {
        if (route.startsWith('/coins/list')) return { ok: true, body: [{ id: 'test-stock', platforms: { solana: mint } }] }
        return { ok: true, body: [{ id: 'test-stock', symbol: 'tstx', name: 'Test Stock', current_price: 100, market_cap: 1, last_updated: new Date(nowMs).toISOString() }] }
      },
      async onchain() { return { ok: true, body: { data: [] } } }
    },
    solana: { async mints() { return new Map([[mint, { decimals: 6, multiplier: 1, next_multiplier: null, next_multiplier_at: null, paused: false, permanent_delegate: null }]]) } },
    reference: {
      async share() { return { price: 100, as_of: nowMs / 1000, source: 'test' } },
      async multiplier() { return { value: 1, pending: null, reason: null } }
    }
  })
  check('the restored board is available before the first refresh', desk.board().restored === true && desk.board().refreshed_at === saved.refreshed_at)
  const fresh = await desk.refresh()
  check('the first successful refresh replaces restored state', fresh.restored === false && fresh.stale === false && fresh.refreshed_at === new Date(nowMs).toISOString())

  console.log('solana rpc failure')
  let rpcCalls = 0, rpcFails = false
  const flaky = createDesk({
    now: () => nowMs,
    fetchImpl: async () => new Response(JSON.stringify(issuerBody), { status: 200 }),
    cg: {
      plan: 'test',
      async coins(route) {
        if (route.startsWith('/coins/list')) return { ok: true, body: [{ id: 'test-stock', platforms: { solana: mint } }] }
        return { ok: true, body: [{ id: 'test-stock', symbol: 'tstx', name: 'Test Stock', current_price: 100, market_cap: 1, last_updated: new Date(nowMs).toISOString() }] }
      },
      async onchain() { return { ok: true, body: { data: [] } } }
    },
    solana: { async mints() { rpcCalls++; if (rpcFails) throw new Error('timeout'); return new Map([[mint, { decimals: 6, multiplier: 1, next_multiplier: null, next_multiplier_at: null, paused: false, permanent_delegate: null }]]) } },
    reference: {
      async share() { return { price: 100, as_of: nowMs / 1000, source: 'test' } },
      async multiplier() { return { value: 1, pending: null, reason: null } }
    }
  })
  rpcFails = true
  const none = await flaky.refresh()
  check('the rpc is tried twice before giving up', rpcCalls === 2, String(rpcCalls))
  check('with no earlier facts a failure is reported, not carried', none.sources.solana_rpc.ok === false && !none.sources.solana_rpc.carried)
  rpcFails = false
  const good = await flaky.refresh()
  check('a good read is ok', good.sources.solana_rpc.ok === true && !good.rows[0].flags.some((f) => f.code === 'mint_unknown'))
  rpcFails = true
  const carried = await flaky.refresh()
  check('a failed read carries the last mint facts and says so', carried.sources.solana_rpc.carried === true && carried.sources.solana_rpc.facts_age_s === 0 && !carried.rows[0].flags.some((f) => f.code === 'mint_unknown'), JSON.stringify(carried.sources.solana_rpc))

  console.log('pools of a token with no deep pool are read less often')
  let clock = nowMs, poolCalls = 0
  const deepBody = { data: [{ id: 'solana_POOL1', attributes: { name: 'TSTx / USDC', address: 'POOL1', base_token_price_usd: '100', reserve_in_usd: '50000' }, relationships: { base_token: { data: { id: 'solana_' + mint } }, quote_token: { data: { id: 'solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' } }, dex: { data: { id: 'orca' } } } }] }
  let poolsBody = { data: [] }
  const thrifty = createDesk({
    now: () => clock,
    fetchImpl: async () => new Response(JSON.stringify(issuerBody), { status: 200 }),
    cg: {
      plan: 'test',
      async coins(route) {
        if (route.startsWith('/coins/list')) return { ok: true, body: [{ id: 'test-stock', platforms: { solana: mint } }] }
        return { ok: true, body: [{ id: 'test-stock', symbol: 'tstx', name: 'Test Stock', current_price: 100, market_cap: 1, last_updated: new Date(clock).toISOString() }] }
      },
      async onchain() { poolCalls++; return { ok: true, body: poolsBody } }
    },
    solana: { async mints() { return new Map([[mint, { decimals: 6, multiplier: 1, next_multiplier: null, next_multiplier_at: null, paused: false, permanent_delegate: null }]]) } },
    reference: {
      async share() { return { price: 100, as_of: clock / 1000, source: 'test' } },
      async multiplier() { return { value: 1, pending: null, reason: null } }
    }
  })
  const b1 = await thrifty.refresh()
  clock += 5 * 60e3
  const b2 = await thrifty.refresh()
  check('a thin token is not read again five minutes later', poolCalls === 1 && b2.sources.pools.reused === 1 && b2.rows[0].pools_read_at === b1.rows[0].pools_read_at, `${poolCalls} ${JSON.stringify(b2.sources.pools)}`)
  clock += THIN_POOLS_TTL_MS
  poolsBody = deepBody
  await thrifty.refresh()
  check('after the reuse window a thin token is read again', poolCalls === 2)
  clock += 5 * 60e3
  const b4 = await thrifty.refresh()
  check('a token with a deep pool is read on every build', poolCalls === 3 && b4.sources.pools.fetched === 1, String(poolCalls))

  console.log('restored quote refusal')
  const quote = createQuoteService({ desk: { board: () => ({ ...saved, restored: true }) }, jupiter: { async quote() { throw new Error('must not run') } } })
  const refused = await quote({ mint, side: 'buy', sizeUsd: 100 })
  check('quotes refuse a restored board with the specific reason', refused.status === 409 && refused.body.error === 'board_restored')
} finally {
  fs.rmSync(workDir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const failure of failures) console.log(failure); process.exit(1) }
