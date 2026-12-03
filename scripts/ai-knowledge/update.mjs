import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { validateSources, fetchSource, serializeCorpus } from './corpus.mjs'

const sourceUrl = new URL('./sources.json', import.meta.url)
const output = new URL('../../libs/remix-code-reader/src/services/aiTronDocsCorpus.js', import.meta.url)
const candidateDir = new URL('../../.codex-tmp/ai-docs/', import.meta.url)
const candidates = new URL('candidates.json', candidateDir)
const source = JSON.parse(readFileSync(sourceUrl, 'utf8'))
const mode = process.argv[2]
if (!['--fetch', '--verify-sources', '--build', '--check'].includes(mode)) throw new Error('Use --fetch, --verify-sources, --build, or --check.')
validateSources(source, mode !== '--fetch')

if (mode === '--fetch' || mode === '--verify-sources') {
  const results = []
  // Fixed small allowlist. No crawling, user queries, or workspace data uploads.
  for (const doc of source.documents) results.push(await fetchSource(doc))
  if (mode === '--fetch') {
    mkdirSync(candidateDir, { recursive: true })
    writeFileSync(candidates, JSON.stringify({ fetchedAt: new Date().toISOString(), documents: results }, null, 2) + '\n')
    console.log('Candidate hashes fetched. Review official sources, then explicitly update reviewedSourceSha256 in sources.json. No runtime corpus changed.')
  } else {
    const changed = results.filter(r => source.documents.find(d => d.id === r.id).reviewedSourceSha256 !== r.sourceSha256).map(r => r.id)
    console.log(JSON.stringify({ checked: results.length, changed }, null, 2))
    if (changed.length) process.exitCode = 2
  }
} else {
  const text = serializeCorpus(source)
  if (mode === '--check') {
    if (!existsSync(output) || readFileSync(output, 'utf8') !== text) throw new Error('Generated corpus differs from the reviewed manifest. Run ai:docs:build after review.')
    console.log(`Corpus ${source.corpusVersion}: ${source.documents.length} reviewed documents, generated artifact matches.`)
  } else {
    if (existsSync(output)) {
      const previous = JSON.parse(readFileSync(output, 'utf8').split('export default ')[1])
      const current = JSON.parse(text.split('export default ')[1])
      if (previous.sourceManifestSha256 !== current.sourceManifestSha256 && previous.corpusVersion === current.corpusVersion) throw new Error('Bump corpusVersion before changing reviewed content or source hashes.')
    }
    const candidate = JSON.parse(readFileSync(candidates, 'utf8'))
    if (source.documents.some(d => !candidate.documents.some(c => c.id === d.id && c.sourceSha256 === d.reviewedSourceSha256))) throw new Error('Reviewed hashes do not match fetched candidates; fetch and review first.')
    // Atomic replace avoids exposing half-written JSON to a dev-server rebuild.
    const { renameSync } = await import('node:fs')
    const temporary = new URL(`${output.href}.tmp`)
    writeFileSync(temporary, text)
    renameSync(temporary, output)
    console.log(`Built ${source.corpusVersion}; ${source.documents.length} reviewed summaries.`)
  }
}
