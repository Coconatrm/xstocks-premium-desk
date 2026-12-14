import { createGate, createRateLimiter, clientKey } from '../lib/limits.mjs'

let passed = 0, failed = 0
const failures = []
const check = (name, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + name); return }
  failed++; const line = '  FAIL ' + name + (detail ? ': ' + detail : ''); failures.push(line); console.log(line)
}

console.log('rate limiter')
let at = 0
const limiter = createRateLimiter({ perMinute: 2, now: () => at })
check('initial capacity is available', limiter.take('a').ok && limiter.take('a').ok)
const empty = limiter.take('a')
check('empty bucket reports retry seconds', !empty.ok && empty.retry_after_s === 30, JSON.stringify(empty))
at = 30_000
check('tokens refill continuously', limiter.take('a').ok)

const batchLimiter = createRateLimiter({ perMinute: 2, now: () => 0 })
check('a batch consumes its full rate budget atomically', batchLimiter.take('batch', 2).ok && !batchLimiter.take('batch').ok)
const rejectedBatch = createRateLimiter({ perMinute: 2, now: () => 0 })
check('an oversized batch does not consume a partial budget', !rejectedBatch.take('batch', 3).ok && rejectedBatch.take('batch', 2).ok)

let evictAt = 0
const evicting = createRateLimiter({ perMinute: 1, maxKeys: 2, now: () => evictAt })
evicting.take('old')
evicting.take('kept')
evictAt = 60_000
evicting.take('kept')
evicting.take('new')
check('oldest-touched key is evicted at the cap', evicting.take('old').ok)

console.log('gate')
let release
const gate = createGate({ max: 1 })
const first = gate.run(() => new Promise((resolve) => { release = resolve }))
await Promise.resolve()
check('gate rejects excess work without a queue', (await gate.run(async () => 'second')).busy === true)
release('first')
check('gate returns the completed result', await first === 'first')
check('gate releases capacity after completion', await gate.run(async () => 'next') === 'next')

let answerFirst
let settleFirst
const heldGate = createGate({ max: 1 })
const timedTask = new Promise((resolve) => { answerFirst = resolve })
timedTask.settled = new Promise((resolve) => { settleFirst = resolve })
const timedResponse = heldGate.run(() => timedTask)
answerFirst('deadline answer')
check('gate returns a deadline answer before underlying settlement', await timedResponse === 'deadline answer')
check('gate keeps the slot while timed-out work is running', (await heldGate.run(async () => 'too soon')).busy === true)
settleFirst()
await timedTask.settled
await Promise.resolve()
check('gate releases the held slot after underlying settlement', await heldGate.run(async () => 'after settle') === 'after settle')

const cappedGate = createGate({ max: 1, holdCapMs: 5 })
const neverSettledTask = Promise.resolve('deadline answer')
neverSettledTask.settled = new Promise(() => {})
check('gate returns while a never-settling task holds the slot', await cappedGate.run(() => neverSettledTask) === 'deadline answer' && (await cappedGate.run(async () => 'too soon')).busy === true)
await new Promise((resolve) => setTimeout(resolve, 10))
check('gate hold cap releases a never-settling task slot', await cappedGate.run(async () => 'after cap') === 'after cap')

console.log('client keys')
const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers })
check('loopback uses the last forwarded address', clientKey(req('127.0.0.1', { 'x-forwarded-for': '198.51.100.1, 203.0.113.9', 'x-real-ip': '192.0.2.1' })) === '203.0.113.9')
check('loopback falls back to real IP', clientKey(req('::1', { 'x-real-ip': '2001:db8::7' })) === '2001:db8::7')
check('non-loopback ignores forged headers', clientKey(req('203.0.113.4', { 'x-forwarded-for': '198.51.100.2', 'x-real-ip': '198.51.100.3' })) === '203.0.113.4')
check('garbage forwarded headers fall back to the socket', clientKey(req('::ffff:127.0.0.1', { 'x-forwarded-for': 'not an address', 'x-real-ip': 'also bad' })) === '::ffff:127.0.0.1')
check('oversized forwarded headers fall back safely', clientKey(req('127.0.0.1', { 'x-forwarded-for': '1'.repeat(65) })) === '127.0.0.1')

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const line of failures) console.log(line); process.exit(1) }
