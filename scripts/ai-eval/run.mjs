import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { dataset, fixtures, root, sha256, readIdeConfig, readLiveConfig, summarizeRun } from './lib.mjs'

const mode = process.argv[2]
if (!['--check', '--live', '--fixture'].includes(mode)) throw new Error('Usage: pnpm eval:ai:check | pnpm eval:ai:live | pnpm test:ai:eval-browser')
const selected = process.env.TRONIDE_EVAL_CASES?.split(',') || dataset.cases.map(c => c.id)
if (!selected.length || new Set(selected).size !== selected.length || selected.some(id => !dataset.cases.some(c => c.id === id))) throw new Error('Unknown or duplicate TRONIDE_EVAL_CASES ID.')
const specs = dataset.cases.filter(c => selected.includes(c.id))
const sourceFiles = ['toolsApi', 'aiTaskRuntime', 'aiTaskProtocol', 'aiToolPolicies', 'aiToolProtocolAdapters', 'aiTronKnowledge', 'aiTronDocs', 'aiTronDocsCorpus'].map(n => `libs/remix-code-reader/src/services/${n}.js`).filter(f => existsSync(path.join(root, f)))
sourceFiles.push('libs/remix-code-reader/src/components/Chat/index.js', 'apps/remix-ide/src/app/udapp/run-tab.js', 'apps/remix-ide-pw/evals/workflows.spec.ts', 'scripts/ai-eval/lib.mjs')
sourceFiles.push('pnpm-lock.yaml', 'apps/remix-ide/src/assets/js/soljson.js')
sourceFiles.push('apps/remix-ide-pw/ai-eval.config.ts', 'scripts/ai-eval/fixture-driver.mjs', 'scripts/ai-eval/run.mjs')
const sourceDigest = () => sha256(sourceFiles.map(f => [f, sha256(readFileSync(path.join(root, f), 'utf8'))]))
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const base = {
  schemaVersion: 1, kind: mode === '--live' ? 'real-model-evaluation' : mode === '--fixture' ? 'deterministic-harness-test-not-model-evaluation' : 'configuration-check-not-model-evaluation',
  datasetVersion: dataset.datasetVersion, promptVersion: dataset.promptVersion,
  datasetSha256: sha256(dataset), fixtureSha256: sha256(fixtures), revision,
  ideTarget: readIdeConfig().target,
  sourceSha256: sourceDigest(), nodeVersion: process.version,
  startedAt: new Date().toISOString(), compilerVersion: dataset.compilerVersion,
  limitations: ['VM is not Nile/TronLink coverage.', 'TronScan lookup is deliberately offline; metadata is not source verification.', 'Browser export is not external TronBox compilation.', 'Uncertainty case injects a fault; it does not broadcast.', 'Documentation answer checks use citations and lexical rubrics, not a semantic correctness oracle.', 'Pass rate describes this fixed sample, not population reliability.']
}
const reportRoot = path.join(root, 'reports/ai-eval')
mkdirSync(reportRoot, { recursive: true })
const dir = mkdtempSync(path.join(reportRoot, `${mode.slice(2)}-`))
let cases
const config = mode === '--fixture' ? { ready: true, model: null } : readLiveConfig()
if (mode === '--check' || !config.ready) {
  cases = specs.map(spec => ({ caseId: spec.id, status: 'blocked', failureCategories: [mode === '--check' ? 'notRunConfigurationCheck' : 'missingModelConfiguration'] }))
} else {
  const run = spawnSync('pnpm', ['exec', 'playwright', 'test', '--config', 'apps/remix-ide-pw/ai-eval.config.ts'], {
    cwd: root, stdio: 'inherit', env: { ...process.env, PLAYWRIGHT_NO_COPY_PROMPT: '1', TRONIDE_EVAL_OUTPUT_DIR: dir, TRONIDE_EVAL_MODE: mode === '--fixture' ? 'fixture' : 'live' }
  })
  cases = specs.map(spec => {
    const file = path.join(dir, `${spec.id}.json`)
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { caseId: spec.id, status: 'blocked', failureCategories: ['harnessDidNotProduceResult'] }
  })
  if (run.error || run.status !== 0) process.exitCode = 1
}
const report = { ...base, model: config.ready ? config.model : null, cases, summary: summarizeRun(cases) }
report.sourceChangedDuringRun = sourceDigest() !== base.sourceSha256
if (report.sourceChangedDuringRun) {
  report.invalidReason = 'Source changed during evaluation; do not use this mixed-revision run as a baseline.'
  process.exitCode = 1
}
const reportPath = path.join(dir, 'report.json')
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
console.log(JSON.stringify({ report: reportPath, kind: base.kind, sourceChangedDuringRun: report.sourceChangedDuringRun, ...(report.invalidReason ? { invalidReason: report.invalidReason } : {}), ...report.summary }, null, 2))
if (mode === '--live' && !config.ready) process.exitCode = 2
if (report.summary.executed && report.summary.passed !== report.summary.executed) process.exitCode = 1
