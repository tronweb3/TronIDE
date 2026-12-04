import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { searchTronDocs, TRON_DOCS_CORPUS } from '../../libs/remix-code-reader/src/services/aiTronDocs.js'
import { sha256, root, summarizeRun } from '../ai-eval/lib.mjs'

const dataset = JSON.parse(readFileSync(new URL('./eval-cases.json', import.meta.url)))
const results = dataset.cases.map((test, i) => {
  const started = performance.now()
  const result = searchTronDocs({ query: test.query, ...(test.version ? { version: test.version } : {}) })
  const ids = result.data.documents.map(doc => doc.id)
  const rank = test.expected ? ids.indexOf(test.expected) + 1 : null
  const passed = test.expected ? rank === 1 : result.data.status === 'needs_review' && !ids.length
  return { caseId: `retrieval-${i + 1}`, status: passed ? 'passed' : 'failed', failureCategories: passed ? [] : ['retrievalMismatch'], rank, noEvidenceExpected: !test.expected, durationMs: performance.now() - started }
})
const answerable = results.filter(r => !r.noEvidenceExpected)
const unanswerable = results.filter(r => r.noEvidenceExpected)
const report = {
  schemaVersion: 1, kind: 'deterministic-retrieval-evaluation-not-model-evaluation',
  datasetVersion: dataset.datasetVersion, datasetSha256: sha256(dataset), corpusVersion: TRON_DOCS_CORPUS.corpusVersion, corpusSha256: TRON_DOCS_CORPUS.sourceManifestSha256,
  cases: results, summary: summarizeRun(results),
  metrics: {
    hitAt1: answerable.filter(r => r.rank === 1).length / answerable.length,
    hitAt3: answerable.filter(r => r.rank > 0 && r.rank <= 3).length / answerable.length,
    meanReciprocalRank: answerable.reduce((sum, r) => sum + (r.rank > 0 ? 1 / r.rank : 0), 0) / answerable.length,
    noEvidenceAccuracy: unanswerable.filter(r => r.status === 'passed').length / unanswerable.length
  },
  limitations: ['Small curated bilingual sample, not population retrieval quality.', 'Citation/answer behavior is tested separately; no real model was called.']
}
const dir = path.join(root, 'reports/ai-eval')
mkdirSync(dir, { recursive: true })
const output = path.join(mkdtempSync(path.join(dir, 'retrieval-')), 'report.json')
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
console.log(JSON.stringify({ report: output, ...report.summary, metrics: report.metrics }, null, 2))
if (report.summary.passed !== results.length) process.exitCode = 1
