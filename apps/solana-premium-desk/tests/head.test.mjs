// HEAD of a page answers 200 without a body (uptime monitors); HEAD on the API is refused with an Allow header.
import http from 'node:http'
import { once } from 'node:events'
import { createHttpServer } from '../server.mjs'

let passed = 0, failed = 0
const check = (name, cond) => { if (cond) { passed++; console.log('  ok   ' + name) } else { failed++; console.log('  FAIL ' + name) } }
const server = createHttpServer({ desk: { board: () => ({ rows: [] }), async lookalikes () { return {} } }, backtester: { async run () { return {} } }, cg: { plan: 'test' }, jupiter: {}, now: () => 0, env: {} })
server.listen(0, '127.0.0.1'); await once(server, 'listening')
const ask = (method, path) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path }, (res) => {
    let body = ''; res.setEncoding('utf8'); res.on('data', (c) => { body += c }); res.on('end', () => resolve({ status: res.statusCode, allow: res.headers.allow, body }))
  })
  req.on('error', reject); req.end()
})
try {
  const head = await ask('HEAD', '/')
  check('HEAD / answers 200 with no body', head.status === 200 && head.body === '')
  const api = await ask('HEAD', '/api/quote?mint=x')
  check('HEAD on the API is 405 with Allow: GET', api.status === 405 && api.allow === 'GET')
  const post = await ask('POST', '/')
  check('POST on a page is 405 with Allow: GET, HEAD', post.status === 405 && post.allow === 'GET, HEAD')
} finally { await new Promise((r) => server.close(r)) }
console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
