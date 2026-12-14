import { isIP } from 'node:net'

export function createRateLimiter({ perMinute, maxKeys = 10_000, now = Date.now } = {}) {
  if (typeof perMinute !== 'number' || !Number.isFinite(perMinute) || perMinute <= 0) throw new TypeError('perMinute must be a positive finite number')
  if (!Number.isInteger(maxKeys) || maxKeys <= 0) throw new TypeError('maxKeys must be a positive integer')
  if (typeof now !== 'function') throw new TypeError('now must be a function')
  const entries = new Map()
  const refillPerMs = perMinute / 60_000
  let touch = 0

  const evictOldest = () => {
    let oldestKey
    let oldestTouch = Infinity
    for (const [key, entry] of entries) {
      if (entry.touch < oldestTouch) {
        oldestKey = key
        oldestTouch = entry.touch
      }
    }
    if (oldestKey !== undefined) entries.delete(oldestKey)
  }

  return {
    take(key, count = 1) {
      if (!Number.isInteger(count) || count <= 0) throw new TypeError('count must be a positive integer')
      const normalized = String(key ?? '')
      const at = now()
      let entry = entries.get(normalized)
      if (!entry) {
        if (entries.size >= maxKeys) evictOldest()
        entry = { tokens: perMinute, at, touch: 0 }
        entries.set(normalized, entry)
      } else {
        const elapsed = Math.max(0, at - entry.at)
        entry.tokens = Math.min(perMinute, entry.tokens + elapsed * refillPerMs)
        entry.at = at
      }
      entry.touch = ++touch
      if (entry.tokens >= count) {
        entry.tokens -= count
        return { ok: true, retry_after_s: 0 }
      }
      return { ok: false, retry_after_s: Math.max(1, Math.ceil((count - entry.tokens) / refillPerMs / 1000)) }
    }
  }
}

export function createGate({ max, holdCapMs = 60_000 } = {}) {
  if (!Number.isInteger(max) || max <= 0) throw new TypeError('max must be a positive integer')
  if (typeof holdCapMs !== 'number' || !Number.isFinite(holdCapMs) || holdCapMs <= 0) throw new TypeError('holdCapMs must be a positive finite number')
  let active = 0
  return {
    run(fn) {
      if (typeof fn !== 'function') throw new TypeError('fn must be a function')
      if (active >= max) return Promise.resolve({ busy: true })
      active++
      let task
      try {
        task = fn()
      } catch (error) {
        active--
        return Promise.reject(error)
      }
      const response = Promise.resolve(task)
      if (!task?.settled) return response.finally(() => { active-- })
      let released = false
      const release = () => {
        if (released) return
        released = true
        active--
      }
      const timer = setTimeout(release, holdCapMs)
      Promise.resolve(task.settled).catch(() => {}).finally(() => {
        clearTimeout(timer)
        release()
      })
      return response
    }
  }
}

const headerValue = (value) => Array.isArray(value) ? value.join(',') : typeof value === 'string' ? value : ''
const validAddress = (value) => {
  const address = String(value || '').trim()
  return address.length > 0 && address.length <= 64 && isIP(address) ? address : null
}
const isLoopback = (address) => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

export function clientKey(req) {
  const remote = String(req?.socket?.remoteAddress || '')
  if (!isLoopback(remote)) return remote
  const forwarded = headerValue(req?.headers?.['x-forwarded-for']).split(',').at(-1)
  return validAddress(forwarded) || validAddress(headerValue(req?.headers?.['x-real-ip'])) || remote
}
