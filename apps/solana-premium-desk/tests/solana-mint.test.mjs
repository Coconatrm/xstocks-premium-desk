// apps/solana-premium-desk/tests/solana-mint.test.mjs: parsed Solana mint facts.
//
// Run: node apps/solana-premium-desk/tests/solana-mint.test.mjs

import { mintFacts, createSolana, PUBLIC_RPC, FALLBACK_RPCS } from '../lib/solana-mint.mjs'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const line = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(line); console.log(line)
}

const parsed = (info) => ({
  owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  data: { parsed: { info } }
})

console.log('mint authorities')
{
  const facts = mintFacts(parsed({
    decimals: 6,
    supply: '1000',
    mintAuthority: 'MintAuthority1111111111111111111111111111',
    freezeAuthority: 'FreezeAuthority11111111111111111111111111'
  }))
  check('returns the mint authority address', facts.mint_authority === 'MintAuthority1111111111111111111111111111')
  check('returns the freeze authority address', facts.freeze_authority === 'FreezeAuthority11111111111111111111111111')
}
{
  const facts = mintFacts(parsed({ decimals: 9, supply: '0', mintAuthority: null, freezeAuthority: null }))
  check('a revoked mint authority is null', facts.mint_authority === null)
  check('a revoked freeze authority is null', facts.freeze_authority === null)
}

console.log('endpoints')
{
  const mintList = Array.from({ length: 25 }, (_, i) => 'Mint' + i)
  const fakeAccount = { owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', data: { parsed: { info: { decimals: 8, extensions: [] } } } }
  const make = (failing) => {
    const calls = []
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ url, n: body.params[0].length })
      if (failing.has(url)) return new Response('busy', { status: 503 })
      return new Response(JSON.stringify({ result: { value: body.params[0].map(() => fakeAccount) } }), { status: 200 })
    }
    return { calls, fetchImpl }
  }
  const fallback = FALLBACK_RPCS[0].url
  check('five free public endpoints from three operators', 1 + FALLBACK_RPCS.length === 5)
  {
    const { calls, fetchImpl } = make(new Set())
    const solana = createSolana({ fetchImpl, env: {} })
    const out = await solana.mints(mintList)
    check('the public endpoint reads 25 mints in one call', calls.length === 1 && calls[0].url === PUBLIC_RPC && out.size === 25 && solana.last_endpoint === 'solana-public')
  }
  {
    const { calls, fetchImpl } = make(new Set([PUBLIC_RPC]))
    const solana = createSolana({ fetchImpl, env: {} })
    const out = await solana.mints(mintList)
    check('a failing public endpoint moves to the next operator', calls.length === 2 && calls[1].url === fallback && out.size === 25 && out.get('Mint24')?.decimals === 8 && solana.last_endpoint === 'pocket', JSON.stringify(calls))
  }
  {
    const { calls, fetchImpl } = make(new Set([PUBLIC_RPC, FALLBACK_RPCS[0].url]))
    const out = await createSolana({ fetchImpl, env: {} }).mints(mintList)
    const viaPublicNode = calls.filter((c) => c.url === 'https://solana-rpc.publicnode.com')
    check('PublicNode is asked in batches of 10', viaPublicNode.length === 3 && viaPublicNode.every((c) => c.n <= 10) && out.size === 25, JSON.stringify(calls))
  }
  {
    const reserveUrl = 'https://reserve.invalid/?key=RESERVE1'
    const publics = [PUBLIC_RPC, ...FALLBACK_RPCS.map((e) => e.url)]
    const { calls, fetchImpl } = make(new Set(publics))
    const solana = createSolana({ fetchImpl, env: { SOLANA_RPC_RESERVE_URL: reserveUrl } })
    const out = await solana.mints(mintList)
    check('five public endpoints, then our reserve last', new Set(calls.map((c) => c.url)).size === 6 && calls.at(-1).url === reserveUrl && out.size === 25 && solana.last_endpoint === 'reserve', JSON.stringify(calls.map((c) => c.url)))
  }
  {
    const { fetchImpl } = make(new Set([PUBLIC_RPC, ...FALLBACK_RPCS.map((e) => e.url)]))
    let error = null
    try { await createSolana({ fetchImpl, env: {} }).mints(mintList) } catch (e) { error = e }
    check('when every endpoint fails the last error is thrown', error && /publicnode-2/.test(error.message), String(error?.message))
  }
  {
    const keyedUrl = 'https://keyed.invalid/?api-key=SECRET123'
    const { calls, fetchImpl } = make(new Set([keyedUrl]))
    let error = null
    try { await createSolana({ fetchImpl, env: { SOLANA_RPC_URL: keyedUrl, SOLANA_RPC_FALLBACK: 'off' } }).mints(mintList) } catch (e) { error = e }
    check('a configured endpoint goes first, fallback can be switched off', calls.length === 1 && calls[0].url === keyedUrl && error)
    check('an error never carries the configured URL or its key', error && !error.message.includes('SECRET123') && !error.message.includes('keyed.invalid'), error?.message)
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const line of failures) console.log(line); process.exit(1) }
