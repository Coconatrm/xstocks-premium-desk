// apps/solana-premium-desk/tests/solana-mint.test.mjs: parsed Solana mint facts.
//
// Run: node apps/solana-premium-desk/tests/solana-mint.test.mjs

import { mintFacts } from '../lib/solana-mint.mjs'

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

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const line of failures) console.log(line); process.exit(1) }
