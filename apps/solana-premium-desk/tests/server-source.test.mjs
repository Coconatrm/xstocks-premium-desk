// apps/solana-premium-desk/tests/server-source.test.mjs: startup environment loading source checks.
//
// Run: node apps/solana-premium-desk/tests/server-source.test.mjs

import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

let passed = 0, failed = 0
const failures = []
const check = (label, cond, detail) => {
  if (cond) { passed++; console.log('  ok   ' + label); return }
  failed++; const line = '  FAIL ' + label + (detail ? ': ' + detail : ''); failures.push(line); console.log(line)
}

const source = fs.readFileSync(fileURLToPath(new URL('../server.mjs', import.meta.url)), 'utf8')
const appSource = fs.readFileSync(fileURLToPath(new URL('../public/app.js', import.meta.url)), 'utf8')
const pageSource = fs.readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)), 'utf8')
const start = source.indexOf('export function startServer')
const direct = source.indexOf('\nif (process.argv[1]', start)
const body = source.slice(start, direct)
const existsAt = body.indexOf('fs.existsSync(ENV_FILE)')
const loadAt = body.indexOf('process.loadEnvFile(ENV_FILE)')
const envAt = body.indexOf('const { env = process.env } = options')

console.log('server startup source')
check('startServer builds the adjacent environment file path', body.includes("const ENV_FILE = path.join(HERE, '.env')"))
check('startServer guards environment loading with file existence', existsAt >= 0 && existsAt < loadAt)
check('startServer guards environment loading with API availability', body.includes("typeof process.loadEnvFile === 'function'") && loadAt >= 0)
check('startServer loads before reading the environment', loadAt >= 0 && loadAt < envAt)

console.log('public board disclosures')
check('missing multipliers render as n/a', appSource.includes("r.multiplier == null ? 'n/a'"))
check('unknown sessions have listing-specific text', appSource.includes('market session unknown for this listing'))
check('backtest dates include New York time', appSource.includes("timeZone: 'America/New_York'") && appSource.includes("timeStyle: 'short'"))
check('live quote age is shown and turns stale after 30 seconds', appSource.includes('Quote age:') && appSource.includes('ageS > 30') && appSource.includes("quoteBox.classList.toggle('stale', stale)"))
check('quote box shows board age, carried reference, and worst flag', appSource.includes("addQuote('Board refreshed'") && appSource.includes('reference_carried') && appSource.includes("addQuote('Worst flag'"))
check('stale boards show a banner', pageSource.includes('id="stale-banner"') && appSource.includes("board.stale !== true"))
check('Escape uses the dialog close handler that clears the quote timer', appSource.includes("const closeDetail = () =>") && appSource.includes("if (e.key === 'Escape') closeDetail()"))
check('closed-market quote notes are rendered with the cost', appSource.includes("addQuote('Cost versus pool'") && appSource.includes("if (j.note) quoteOut.append"))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) { for (const failure of failures) console.log(failure); process.exit(1) }
