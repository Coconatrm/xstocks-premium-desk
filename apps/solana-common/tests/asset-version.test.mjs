// apps/solana-common/tests/asset-version.test.mjs: content-hashed asset URLs in a page, and the desk serving them.
//
// Run: node apps/solana-common/tests/asset-version.test.mjs

import { once } from 'node:events'
import { assetHash, versionAssetUrls } from '../lib/asset-version.mjs'
import { createHttpServer } from '../../solana-premium-desk/server.mjs'

let passed = 0, failed = 0
const check = (label, cond) => { if (cond) { passed++; console.log('  ok   ' + label) } else { failed++; console.log('  FAIL ' + label) } }

const html = '<script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><script src="app.js" type="module"></script><a href="/other.css">x</a>'
const assets = { '/theme.js': Buffer.from('t1'), '/style.css': Buffer.from('s1'), '/app.js': Buffer.from('a1') }
const out = versionAssetUrls(html, assets)
check('an absolute src gets its hash', out.includes(`src="/theme.js?v=${assetHash(assets['/theme.js'])}"`))
check('an absolute href gets its hash', out.includes(`href="/style.css?v=${assetHash(assets['/style.css'])}"`))
check('a relative src is made absolute and hashed', out.includes(`src="/app.js?v=${assetHash(assets['/app.js'])}"`))
check('a path that is not an asset is left alone', out.includes('href="/other.css"'))
check('a changed file changes its URL', versionAssetUrls(html, { ...assets, '/style.css': Buffer.from('s2') }) !== out)
check('the hash is 12 hex characters', /^[0-9a-f]{12}$/.test(assetHash('x')))

const server = createHttpServer({ desk: { board: () => null }, backtester: {}, cg: { plan: 'public' }, jupiter: {}, env: {} })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = `http://127.0.0.1:${server.address().port}`
try {
  const page = await fetch(base + '/')
  const body = await page.text()
  check('the desk page is no-store', page.headers.get('cache-control') === 'no-store')
  check('the desk page names style, app and theme with a hash', ['style.css', 'app.js', 'theme.js'].every((n) => new RegExp(`"/${n.replace('.', '\\.')}\\?v=[0-9a-f]{12}"`).test(body)))
  const css = await fetch(base + (/href="(\/style\.css\?v=[0-9a-f]{12})"/.exec(body) || [])[1])
  check('a versioned desk asset is served with no-store', css.status === 200 && css.headers.get('cache-control') === 'no-store' && css.headers.get('content-type') === 'text/css; charset=utf-8')
} finally { server.close() }

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
