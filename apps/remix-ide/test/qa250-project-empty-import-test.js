const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { createHash } = require('node:crypto')
// Reuse the existing in-memory filesystem adapter, not a copy of product logic.
const filename = path.join(__dirname, 'workspace-bundle-integrity-test.js')
const source = fs.readFileSync(filename, 'utf8')
const harness = new Module(filename, module)
harness.filename = filename; harness.paths = Module._nodeModulePaths(path.dirname(filename))
harness._compile(source.slice(0, source.indexOf('\ntest(')) + source.slice(source.indexOf('\nfunction fixture ('), source.indexOf('\nasync function preview (')) + '\nmodule.exports = fixture;', filename)
const fixture = harness.exports
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle')
const { createTronProjectBundle, prepareTronProjectBundleImport } = require('../../../libs/remix-code-reader/src/services/tron-project-bundle')
const hash = value => createHash('sha256').update(value).digest('hex')
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const legacyProject = files => {
  const bundle = JSON.parse(JSON.stringify(createTronProjectBundle({ workspace: createWorkspaceBundle({ workspaceName: 'legacy-empty', files: {} }), artifacts: { 'build/old.json': { data: 'e30=' } }, delivery: { description: 'legacy source set' } })))
  const entries = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  bundle.source = { manifest: { kind: 'tronide-workspace-bundle', schemaVersion: 1, workspaceName: 'legacy-empty', fileCount: entries.length, totalChars: entries.reduce((sum, [, text]) => sum + text.length, 0), contentHash: hash(entries.map(([name, text]) => `${name}\u0000${text}`).join('\u0001')), files: entries.map(([name, text]) => ({ path: name, chars: text.length, sha256: hash(text) })) }, files }
  for (const key of ['kind', 'schemaVersion', 'contentHash', 'fileCount', 'totalChars']) bundle.manifest.source[key] = bundle.source.manifest[key]
  bundle.manifest.totalBytes = bundle.source.manifest.totalChars + bundle.manifest.totalArtifactBytes
  const { bundleHash: _hash, ...manifest } = bundle.manifest
  bundle.manifest.bundleHash = hash(JSON.stringify(canonical({ manifest, source: bundle.source, artifacts: bundle.artifacts, components: bundle.components })))
  return bundle
}
for (const count of [0, 1, 2]) {
  test(`QA250 #88 ${count} safe sources after exclusion determine whether the legacy project is importable`, () => {
    const safe = Object.fromEntries(Array.from({ length: count }, (_, i) => [`Public${i}.sol`, `// public source ${i}`]))
    const bundle = legacyProject({ ...safe, '.env': 'SYNTHETIC_LEGACY_VALUE=fixture' })
    const original = JSON.stringify(bundle)
    const result = prepareTronProjectBundleImport(bundle)
    assert.equal(result.ok, count > 0)
    if (count) assert.deepEqual(result.bundle.source.files, safe)
    else { assert.equal(result.bundle, null); assert.deepEqual(result.errors, ['No files to import.']) }
    assert.equal(JSON.stringify(bundle), original)
  })
}
test('QA250 #88 multiple excluded sources cannot create an importable empty project', () => {
  const result = prepareTronProjectBundleImport(legacyProject({ '.env': 'FIRST=synthetic', 'mnemonic.md': 'second synthetic private-path fixture' }))
  assert.equal(result.ok, false)
  assert.equal(result.bundle, null)
  assert.deepEqual(result.errors, ['No files to import.'])
  assert.doesNotMatch(JSON.stringify(result.errors), /FIRST|second synthetic/)
})
test('QA250 #88 original integrity failures take precedence over all-excluded handling', () => {
  for (const part of ['source', 'artifact']) {
    const bundle = legacyProject({ '.env': 'SYNTHETIC_LEGACY_VALUE=fixture' })
    if (part === 'source') bundle.source.files['.env'] += 'tampered'
    else bundle.artifacts['build/old.json'] = 'e10='
    const result = prepareTronProjectBundleImport(bundle)
    assert.equal(result.ok, false)
    assert.ok(result.errors.some(message => /integrity|hash|match/.test(message)))
    assert.ok(!result.errors.includes('No files to import.'))
  }
})
test('QA250 #88 unfiltered data-only preparation is not reclassified by the legacy-source policy', () => {
  const bundle = legacyProject({})
  const result = prepareTronProjectBundleImport(bundle)
  assert.equal(result.ok, true, result.errors.join(' '))
  assert.equal(result.bundle, bundle)
})
for (const destination of ['new-workspace', 'active']) {
  test(`QA250 #88 FileManager ${destination} rejects all-excluded sources before mutation`, async () => {
    const h = fixture()
    const bundle = legacyProject({ '.env': 'SYNTHETIC_LEGACY_VALUE=fixture' })
    const before = { files: [...h.files], dirs: [...h.dirs], workspace: h.provider.getWorkspace(), checkpoint: h.checkpoint() }
    let creations = 0; let mutations = 0
    h.manager._createProjectImportWorkspace = async () => { creations++; throw new Error('Unexpected workspace creation') }
    h.manager.beginWorkspaceMutation = () => { mutations++; throw new Error('Unexpected mutation') }
    const preview = await h.manager.previewProjectBundle(bundle)
    const result = await h.manager.importProjectBundle(bundle, { destination, conflict: 'skip', previewId: preview.previewId })
    assert.equal(preview.ok, false)
    assert.equal(result.ok, false)
    assert.deepEqual(result.errors, ['No files to import.'])
    assert.equal(creations, 0); assert.equal(mutations, 0)
    assert.deepEqual({ files: [...h.files], dirs: [...h.dirs], workspace: h.provider.getWorkspace(), checkpoint: h.checkpoint() }, before)
    assert.equal(h.manager._workspaceMutationOwner, null)
  })
}
