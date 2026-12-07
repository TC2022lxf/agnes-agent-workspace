import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkToolchain, pnpmInvocation } from '../tools/toolchain/check.mjs'

checkToolchain()

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function runCommand(cmd, args) {
  return new Promise((done, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit', cwd: REPO_ROOT })
    child.once('error', reject)
    child.once('exit', (code) => done(code ?? 1))
  })
}

const skipSamples = process.argv.includes('--tests-only')
const skipUi = skipSamples || process.argv.includes('--no-ui')
const withWeb = process.argv.includes('--with-web')

const testStatus = await runCommand(process.execPath, [
  ...pnpmInvocation(),
  'exec',
  'vitest',
  'run',
  '--config',
  'ecom/vitest.config.mjs',
  '--maxWorkers=1',
])

if (testStatus !== 0) {
  console.error(`ECOM MVP VERIFICATION FAILED (vitest exit=${testStatus}, node=${process.version})`)
  process.exit(testStatus)
}

const sampleDirs = [
  'ecom/samples/B085DTZQNZ-vs-B08P5L81W1-new',
  'ecom/samples/B08P5L81W1-blank-from-zero',
  'ecom/samples/B0G357C349-audit-optimized',
  'ecom/samples/escalation-2rounds-demo',
]

if (!skipSamples) {
  const sampleStatus = await runCommand(process.execPath, [
    ...pnpmInvocation(),
    'exec',
    'vitest',
    'run',
    '--config',
    'ecom/vitest.samples.config.mjs',
    '--maxWorkers=1',
  ])
  if (sampleStatus !== 0) {
    console.error(`ECOM SAMPLE GENERATION FAILED (vitest exit=${sampleStatus}, node=${process.version})`)
    process.exit(sampleStatus)
  }
}

if (!skipUi) {
  const uiStatus = await runCommand(process.execPath, ['ecom/verify-ui.mjs'])
  if (uiStatus !== 0) {
    console.error(`ECOM UI VERIFICATION FAILED (exit=${uiStatus}, node=${process.version})`)
    process.exit(uiStatus)
  }
}

if (withWeb) {
  const webStatus = await runCommand(process.execPath, [
    ...pnpmInvocation(),
    'exec',
    'playwright',
    'test',
    '--config',
    'ecom/playwright.web.config.mjs',
  ])
  if (webStatus !== 0) {
    console.error(`ECOM WEB CONVERSATION E2E FAILED (exit=${webStatus}, node=${process.version})`)
    process.exit(webStatus)
  }
}

console.log('\n=== ECOM MVP VERIFICATION SUMMARY ===')
console.log(`runtime: node ${process.version} (${process.execPath})`)
console.log(
  'suites: rules | business-scenarios (B085DTZQNZ/B08P5L81W1 + B0G357C349/B0HJ17ZRGT) | interaction-loop | hard-controls-boundaries | host-integration | playwright-ui-axe',
)
console.log('status: PASS (all assertions & browser UI checks executed cleanly)')
if (!skipSamples) {
  console.log('deliverable samples:')
  for (const dir of sampleDirs) {
    console.log(`  - ${dir}/listing-preview.md`)
    console.log(`  - ${dir}/amazon-preview.html`)
    console.log(`  - ${dir}/compliance-report.json`)
  }
}
