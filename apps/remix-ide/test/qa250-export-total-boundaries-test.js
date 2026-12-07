'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorkspaceBundle, validateWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const { fixture, nearLimit } = require('./fixtures/qa250-export-total.cjs')

// Keep the complete large-payload boundary matrix in the required frontend gate.
// Mutation baselines use the focused editor/quota case in qa250-nov13-return-test.
for (const kind of ['workspace', 'project']) {
  for (const total of [11999999, 12000000, 12000001, 31 * 399999]) {
    test(`QA250 ${kind} partial export at ${total} total characters retains a valid bundle`, async () => {
      const files = { ...nearLimit(), 'tail.txt': 'y'.repeat(total - 30 * 399999) }
      const manager = fixture(files)
      const bundle = kind === 'workspace' ? await manager.exportWorkspaceBundle() : await manager.exportProjectBundle({ collectMetadata: false })
      const exported = kind === 'workspace' ? bundle : bundle.source
      assert.equal(validateWorkspaceBundle(exported).ok, true)
      assert.equal(Object.keys(exported.files).length, total > 12000000 ? 30 : 31)
      assert.equal(exported.files['f00.txt'], files['f00.txt'])
      assert.equal(exported.files['tail.txt'], total > 12000000 ? undefined : files['tail.txt'])
      assert.equal(bundle.warnings.length, total > 12000000 ? 1 : 0)
      if (total > 12000000) {
        assert.equal(bundle.warnings[0].path, 'tail.txt')
        assert.match(bundle.warnings[0].reason, /12000000/)
        if (kind === 'project') assert.equal(bundle.manifest.completeness, 'incomplete')
      }
    })
  }
}
test('QA250 strict creation/import still rejects total-overflow payloads', () => {
  const files = { ...nearLimit(), 'tail.txt': 'y'.repeat(31) }
  assert.throws(() => createWorkspaceBundle({ workspaceName: 'qa250', files }), /12000000/)
  const bundle = JSON.parse(JSON.stringify(createWorkspaceBundle({ workspaceName: 'qa250', files: nearLimit() })))
  bundle.files['tail.txt'] = files['tail.txt']
  assert.equal(validateWorkspaceBundle(bundle).ok, false)
})
