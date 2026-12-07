'use strict'
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const native = path.join(__dirname, '../frontend-incremental-fixes-test.js')
const harness = new Module(native, module)
harness.filename = native; harness.paths = Module._nodeModulePaths(path.dirname(native))
const source = fs.readFileSync(native, 'utf8')
harness._compile(source.slice(0, source.indexOf('\ntest(')) + '\nmodule.exports = { FileManager };', native)
const { FileManager } = harness.exports

function fixture (files, buffer) {
  const manager = Object.create(FileManager.prototype)
  Object.assign(manager, {
    _workspaceBundleName: () => 'qa250',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa250', generation: 1 }),
    _withUserPermission: (_method, _message, action) => action(),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: buffer === undefined ? {} : { 'tail.txt': true },
    editor: { get: () => buffer },
    currentFile: () => 'f00.txt'
  })
  return manager
}
const nearLimit = () => Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${String(i).padStart(2, '0')}.txt`, 'x'.repeat(399999)]))

module.exports = { fixture, nearLimit }
