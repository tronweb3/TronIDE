/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const Module = require('node:module')
const recoveryFile = path.resolve(__dirname, '../../../libs/remixd/src/staging-recovery.ts')
const recovery = new Module(recoveryFile, module); recovery.filename = recoveryFile; recovery.paths = Module._nodeModulePaths(path.dirname(recoveryFile))
recovery._compile(ts.transpileModule(fs.readFileSync(recoveryFile, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, recoveryFile)
const source = fs.readFileSync(path.resolve(__dirname, '../../../libs/remixd/src/utils.ts'), 'utf8')
function utils (platform) {
  const module = { exports: {} }
  const sourceJS = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const fileSystem = { lstatSync: () => ({ isSymbolicLink: () => false }) }
  // Real production module with platform path semantics and an isolated stat
  // fixture. No host files outside the workspace are read or modified.
  new Function('require', 'module', 'exports', 'process', sourceJS)(name => name === './staging-recovery' ? recovery.exports : name === 'path' ? path[platform] : name === 'fs-extra' ? fileSystem : {}, module, module.exports, { platform: platform === 'win32' ? 'win32' : 'linux', cwd: () => platform === 'win32' ? 'C:\\fixture' : '/fixture' })
  return module.exports
}
for (const platform of ['win32', 'posix']) test('daemon refuses absolute, cross-drive and UNC paths under ' + platform, () => {
  const helper = utils(platform); const root = platform === 'win32' ? 'C:\\shared' : '/shared'
  for (const input of ['D:/outside/a.sol', 'D:\\outside\\a.sol', ...(platform === 'win32' ? ['C:outside.sol'] : []), '//host/share/a.sol', '\\\\host\\share\\a.sol', '../outside.sol', 'contracts/../../outside.sol']) {
    assert.throws(() => helper.absolutePath(input, root), undefined, input)
  }
  assert.equal(helper.absolutePath('contracts/A.sol', root), path[platform].join(root, 'contracts/A.sol'))
  for (const child of ['..contracts/A.sol', '.hidden/A.sol']) {
    let resolved
    assert.doesNotThrow(() => { resolved = helper.absolutePath(child, root) }, 'dots in an ordinary segment are not parent traversal: ' + child)
    assert.equal(resolved, path[platform].join(root, child))
  }
  assert.equal(helper.absolutePath('/', root), root)
  if (platform === 'posix') {
    for (const file of ['a\\b.sol', 'c:x.sol']) assert.equal(helper.absolutePath(file, root), path.posix.join(root, file), 'literal POSIX file: ' + file)
  }
})
test('AI file and directory gates reject drive and backslash paths before any provider call', () => {
  const chat = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
  for (const name of ['_safeWorkspacePath', '_safeWorkspaceDir']) {
    const start = chat.indexOf('  ' + name + ' = (p) => {')
    const end = chat.indexOf('\n  }', start) + 4
    assert.ok(start > 0 && end > start)
    const gate = new Function('return (' + chat.slice(start, end).replace('  ' + name + ' = ', '') + ')')()
    for (const input of ['D:/outside.sol', 'D:\\outside.sol', 'C:outside.sol', '/D:/outside.sol', 'localhost/D:/outside.sol', 'localhostD:/outside.sol', 'browser/localhost/D:/outside.sol', 'browser/localhostD:/outside.sol', 'browserD:/outside.sol', 'browser/D:/outside.sol', '//host/share/file', '\\\\host\\share\\file']) assert.throws(() => gate(input), undefined, name + ': ' + input)
    assert.equal(gate('contracts/A.sol'), 'contracts/A.sol')
    const browserGate = new Function('return (' + chat.slice(start, end).replace('  ' + name + ' = ', '') + ')').call({ state: { reviewMode: { provider: 'browser' } } })
    assert.equal(browserGate('c:x.sol'), 'c:x.sol')
    for (const input of ['c:/x.sol', 'browser/localhost/D:/outside.sol', 'browser/localhostD:/outside.sol']) assert.throws(() => browserGate(input))
    for (const file of ['contracts/a:b.sol', 'docs/a:b.md']) assert.equal(gate(file), file)
  }
})


test('QA250 Git rejects drive-relative targets before spawning a command', () => {
  const filename = path.resolve(__dirname, '../../../libs/remixd/src/services/gitClient.ts')
  const sourceJS = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  let spawned = 0
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'process', sourceJS)(name => {
    if (name === '@remixproject/plugin') return { PluginClient: class {} }
    if (name === 'child_process') return { spawn () { spawned++; return { stdout: { on () {} }, stderr: { on () {} }, on () {} } } }
    return {}
  }, module, module.exports, { platform: 'win32' })
  assert.deepEqual(module.exports.assertCommand('git add c:x.sol', 'linux'), ['add', 'c:x.sol'])
  assert.throws(() => module.exports.assertCommand('git add c:x.sol', 'win32'), /may not override/)
  const client = new module.exports.GitClient()
  client.sharedFolder('C:\\fixture')
  for (const command of ['git log -- D:secret', 'git add D:secret', 'git diff -- D:/secret']) assert.throws(() => client.execute(command), /may not override/)
  assert.equal(spawned, 0)
  client.execute('git log -- contracts/A.sol')
  assert.equal(spawned, 1)
})

test('QA201 returned: actual DApp directory entry rejects drive/provider escape before listing files', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/app/udapp/run-tab.js'), 'utf8')
  const start = source.indexOf('  _dappProjectDirectory (')
  const end = source.indexOf('\n  }', start) + 4
  const gate = new Function('return ({' + source.slice(start, end) + '})._dappProjectDirectory')()
  for (const input of ['D:/outside', '/D:/outside', 'localhost/D:/outside', 'localhostD:/outside', 'browser/localhost/D:/outside', 'browser/localhostD:/outside', '//server/share', 'D:\\outside', '../outside']) assert.throws(() => gate(input), /workspace-relative/, input)
  for (const input of ['tronide-dapp', 'projects/a:b']) assert.equal(gate(input), input)
  assert.equal(gate.call({ fileManager: { mode: 'browser' } }, 'c:app'), 'c:app')
  assert.throws(() => gate.call({ fileManager: { mode: 'localhost' } }, 'c:app'))
})
