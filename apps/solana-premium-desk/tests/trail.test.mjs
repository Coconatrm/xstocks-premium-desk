// The 7-day trail: built from pool candles, share bars and multipliers; only traded hours become points; a failed
// source is said per token and never drawn.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTrail, toPoints } from '../lib/trail.mjs'

let passed = 0
let failed = 0
const check = (name, ok, detail) => { if (ok) { passed++; console.log('  ok  ', name) } else { failed++; console.log('  FAIL', name, detail ?? '') } }

const NOW = Date.parse('2026-12-14T18:00:00Z')
const H = 3600
const nowS = NOW / 1000
// 10 pool candles every hour; the share traded only in 6 of those hours.
const candles = Array.from({ length: 10 }, (_, i) => [nowS - (10 - i) * H, 101, 101, 101, 101, 5])
const bars = Array.from({ length: 6 }, (_, i) => ({ t: new Date((nowS - (10 - i) * H) * 1000).toISOString(), c: 100 }))
const cg = { plan: 'pro', onchain: async () => ({ ok: true, body: { data: { attributes: { ohlcv_list: candles.slice().reverse() } } } }) }
const fetchImpl = async (url) => {
  if (String(url).includes('alpaca')) return new Response(JSON.stringify({ bars }), { status: 200 })
  return new Response(JSON.stringify({ nodes: [] }), { status: 200 })
}
const env = { ALPACA_API_KEY_ID: 'k', ALPACA_API_SECRET_KEY: 's' }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trail-'))
const row = { mint: 'MINT', symbol: 'TSTx', ticker: 'TST', multiplier: 1, headline: { pool: 'POOL' } }

check('points: rounded premium pairs, oldest first', JSON.stringify(toPoints([{ t: 1, premium_pct: 1.2345 }, { t: 2, premium_pct: NaN }])) === '[[1,1.23]]')

const trail = createTrail({ cg, dataDir: dir, env, now: () => NOW, fetchImpl })
await trail.refresh([row])
const t = trail.all().MINT
check('only hours with a traded share are points', t && t.points.length === 6, t)
check('the premium is pool against share x multiplier', t && t.points.every((p) => p[1] === 1), t?.points)
check('the trail is saved for a restart', JSON.parse(fs.readFileSync(path.join(dir, 'trails.json'), 'utf8')).MINT.points.length === 6)

const noAlpaca = createTrail({ cg, dataDir: null, env: {}, now: () => NOW, fetchImpl })
await noAlpaca.refresh([row])
check('without Alpaca keys nothing is built, nothing is invented', Object.keys(noAlpaca.all()).length === 0)

const badCg = { plan: 'pro', onchain: async () => ({ ok: false, error: 'http_500' }) }
const failing = createTrail({ cg: badCg, dataDir: null, env, now: () => NOW, fetchImpl })
await failing.refresh([row])
check('a failed source is named, with no points', failing.all().MINT?.error?.startsWith('pool_candles') && failing.all().MINT.points.length === 0, failing.all().MINT)

// The headline pool is quiet (no candle in the week); a deeper-history pool of the same token is drawn instead, and named.
const asked = []
const quietCg = { plan: 'pro', onchain: async (p) => { asked.push(p); return { ok: true, body: { data: { attributes: { ohlcv_list: String(p).includes('QUIET') ? [] : candles.slice().reverse() } } } } } }
const quietRow = { ...row, headline: { pool: 'QUIET' }, pools: [{ pool: 'QUIET', dollar_pool: true, liquidity_usd: 20000 }, { pool: 'THIN', dollar_pool: true, liquidity_usd: 500 }, { pool: 'OLD', dollar_pool: true, liquidity_usd: 50000 }] }
const fallback = createTrail({ cg: quietCg, dataDir: null, env, now: () => NOW, fetchImpl })
await fallback.refresh([quietRow])
const ft = fallback.all().MINT
check('a quiet headline pool falls back to a deep pool with history, and says so', ft?.points.length === 6 && ft.drawn_from === 'OLD' && ft.pool === 'QUIET', ft)
check('a pool under $10,000 is never drawn from', !asked.some((p) => String(p).includes('THIN')), asked)

fs.rmSync(dir, { recursive: true, force: true })
console.log(`trail: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
