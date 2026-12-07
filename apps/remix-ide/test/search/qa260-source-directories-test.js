/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const nodePath = require('node:path')
require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS' } })
const remixd = require('../../../../libs/remixd/src/utils.ts')
const { searchWorkspaceFiles, createWorkspaceReplacePreview, collectSearchableFiles, DEFAULT_LIMITS, DEFAULT_EXCLUDE_PATTERN } = require('../../src/app/search/workspace-search')

const owned = ['contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'contracts/deep/lib/Own.sol', 'library/Own.sol', 'liberty/Own.sol', 'localhost/lib/BrowserOwned.sol']
const excluded = ['lib/dependency/Package.sol', 'node_modules/Package.sol', 'contracts/node_modules/Package.sol', 'artifacts/Package.sol', '.git/config.txt']
for (const path of [...owned, ...excluded]) {
  test(`QA260 default search respects workspace-owned path ${path}`, () => {
    const files = [{ path, content: 'qa-marker-lib' }]
    const expected = owned.includes(path) ? [path] : []
    assert.deepEqual(searchWorkspaceFiles(files, 'qa-marker-lib').results.map(r => r.path), expected)
    assert.deepEqual(createWorkspaceReplacePreview(files, 'qa-marker-lib', 'qa-replaced').updates.map(r => r.path), expected)
    assert.equal(files[0].content, 'qa-marker-lib')
  })
}

function fileManager (mode, dependencies) {
  const root = mode === 'localhost' ? 'localhost/' : ''
  const contents = Object.fromEntries(['contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'library/Own.sol', ...Array.from({ length: dependencies }, (_, n) => `lib/dependency/${n}.sol`)].map(path => [root + path, 'qa-marker-lib']))
  const reads = []; const walked = []
  return {
    mode,
    contents,
    reads,
    walked,
    async readdir (dir) {
      walked.push(dir)
      const prefix = dir === '/' ? '' : dir.replace(/\/$/, '') + '/'
      const entries = {}
      for (const path of Object.keys(contents)) {
        if (!path.startsWith(prefix)) continue
        const remainder = path.slice(prefix.length); const name = remainder.split('/')[0]
        entries[name] = { path: prefix + name, isDirectory: remainder.includes('/') }
      }
      return entries
    },
    async readFile (path) { reads.push(path); return contents[path] }
  }
}
for (const mode of ['browser', 'localhost']) {
  for (const dependencies of [DEFAULT_LIMITS.maxFiles - 1, DEFAULT_LIMITS.maxFiles, DEFAULT_LIMITS.maxFiles + 1]) {
    test(`QA260 ${mode} source lib directories survive ${dependencies} root dependency files`, async () => {
      const fm = fileManager(mode, dependencies)
      const actual = await collectSearchableFiles(fm, DEFAULT_LIMITS, { excludePattern: DEFAULT_EXCLUDE_PATTERN })
      const root = mode === 'localhost' ? 'localhost/' : ''
      assert.deepEqual(actual.files.map(f => f.path), ['contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'library/Own.sol'].map(p => root + p))
      assert.equal(actual.truncated, false)
      assert.equal(fm.walked.includes(root + 'lib'), false)
      assert.equal(fm.reads.some(p => p.startsWith(root + 'lib/')), false)
    })
  }
  test(`QA260 ${mode} explicit empty exclusion opts dependencies in without displacing source`, async () => {
    const fm = fileManager(mode, 3)
    const actual = await collectSearchableFiles(fm, DEFAULT_LIMITS, { excludePattern: '' })
    assert.equal(actual.files.length, 6)
    assert.equal(actual.truncated, false)
    assert.match(actual.files[0].path, /contracts\/lib\/QaLib\.sol$/)
  })
  test(`QA260 ${mode} explicit recursive lib exclusion remains respected`, async () => {
    const actual = await collectSearchableFiles(fileManager(mode, 3), DEFAULT_LIMITS, { excludePattern: '**/lib/**' })
    assert.deepEqual(actual.files.map(f => f.path), [mode === 'localhost' ? 'localhost/library/Own.sol' : 'library/Own.sol'])
  })
}
test('QA260 replacement preview preserves excluded dependencies and honors a custom source exclusion', () => {
  const files = [...owned, ...excluded].map(path => ({ path, content: '// qa-marker-lib' }))
  const preview = createWorkspaceReplacePreview(files, 'qa-marker-lib', 'qa-replaced')
  assert.equal(preview.canApply, true)
  assert.deepEqual(preview.updates.map(u => u.path).sort(), [...owned].sort())
  for (const update of preview.updates) {
    assert.equal(update.previousContent, '// qa-marker-lib')
    assert.equal(update.content, '// qa-replaced')
  }
  const custom = searchWorkspaceFiles(files, { query: 'qa-marker-lib', excludePattern: 'src/lib/**' })
  assert.equal(custom.results.some(r => r.path === 'src/lib/Utils.sol'), false)
  assert.equal(custom.results.some(r => r.path === 'contracts/lib/QaLib.sol'), true)
  assert.equal(custom.results.some(r => r.path === 'lib/dependency/Package.sol'), true)
})

// QA251 #53: unlike the older prefixed/path-property fixture above, these
// entries come from the real daemon producer reading an owned disk tree.
function daemonFileManager (t, dependencies) {
  const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'qa251-remixd-shape-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const contents = Object.fromEntries([
    'contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'library/Own.sol',
    ...Array.from({ length: dependencies }, (_, n) => `lib/dependency/${n}.sol`)
  ].map(path => [path, `// ${path}\r\nqa-marker-lib\n`]))
  for (const [path, content] of Object.entries(contents)) {
    const target = nodePath.join(root, path)
    fs.mkdirSync(nodePath.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
  const reads = []; const walked = []; const listings = []
  // Only the FileManager/provider transport is adapted: '/' is a virtual
  // provider label; entering 'localhost' calls remixd at its shared root.
  // Directory results are returned untouched, exactly as RemixDProvider does.
  const unprefix = path => path === 'localhost' ? '/' : path.replace(/^localhost\//, '')
  return {
    mode: 'localhost',
    contents,
    reads,
    walked,
    listings,
    async readdir (path) {
      walked.push(path)
      if (path === '/') return { localhost: {} }
      const entries = remixd.resolveDirectory(remixd.absolutePath(unprefix(path), root), root)
      listings.push({ path, entries })
      return entries
    },
    async readFile (path) {
      reads.push(path)
      return fs.readFileSync(remixd.absolutePath(unprefix(path), root), 'utf8')
    },
    diskSnapshot () {
      return Object.fromEntries(Object.keys(contents).map(path => [path, fs.readFileSync(nodePath.join(root, path), 'utf8')]))
    }
  }
}

function assertDaemonShape (fm) {
  assert.equal(fm.walked[0], 'localhost', 'enter the daemon, not the virtual provider label')
  assert.ok(fm.listings.length > 1, 'exercise nested listings as well as the root')
  const nested = fm.listings.find(x => x.path === 'contracts/lib')
  assert.ok(nested, 'traverse the exact relative nested key returned by remixd')
  assert.deepEqual(nested.entries, { 'contracts/lib/QaLib.sol': { isDirectory: false } })
  for (const { entries } of fm.listings) {
    for (const [key, entry] of Object.entries(entries)) {
      assert.equal(key.startsWith('localhost/'), false)
      assert.deepEqual(Object.keys(entry), ['isDirectory'], 'never synthesize a path property')
    }
  }
}

for (const dependencies of [DEFAULT_LIMITS.maxFiles - 1, DEFAULT_LIMITS.maxFiles, DEFAULT_LIMITS.maxFiles + 1]) {
  test(`QA251 #53 real remixd excludes ${dependencies} root dependencies before consuming the file budget`, async t => {
    const fm = daemonFileManager(t, dependencies)
    const expected = ['contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'library/Own.sol']
    const collected = await collectSearchableFiles(fm)
    assertDaemonShape(fm)
    assert.deepEqual(collected.files, expected.map(path => ({ path, content: fm.contents[path] })))
    assert.deepEqual(fm.reads, expected)
    assert.deepEqual(fm.walked, ['localhost', 'contracts', 'contracts/lib', 'src', 'src/lib', 'library'])
    assert.equal(collected.truncated, false); assert.equal(collected.skippedFiles, 0)
    assert.deepEqual(collected.warnings, [])
    const result = searchWorkspaceFiles(collected.files, 'qa-marker-lib')
    assert.deepEqual(result.results.map(({ path, line, column }) => ({ path, line, column })), expected.map(path => ({ path, line: 2, column: 1 })))
    const preview = createWorkspaceReplacePreview(collected.files, 'qa-marker-lib', 'qa-replaced')
    assert.equal(preview.canApply, true)
    assert.deepEqual(preview.updates, expected.map(path => ({ path, previousContent: fm.contents[path], content: `// ${path}\r\nqa-replaced\n` })))
    assert.deepEqual(fm.diskSnapshot(), fm.contents, 'a preview must not write source or excluded dependencies')
  })
}

for (const excludePattern of ['', '**/lib/**']) {
  test(`QA251 #53 real remixd honors explicit exclusion ${JSON.stringify(excludePattern)}`, async t => {
    const fm = daemonFileManager(t, 1)
    const expected = excludePattern === ''
      ? ['contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'lib/dependency/0.sol', 'library/Own.sol']
      : ['library/Own.sol']
    const collected = await collectSearchableFiles(fm, DEFAULT_LIMITS, { excludePattern })
    assert.deepEqual(collected.files.map(f => f.path), expected)
    assert.deepEqual(fm.reads, expected)
    assert.equal(collected.truncated, false); assert.equal(collected.skippedFiles, 0)
    const options = { query: 'qa-marker-lib', excludePattern }
    assert.deepEqual(searchWorkspaceFiles(collected.files, options).results.map(f => f.path), expected)
    const preview = createWorkspaceReplacePreview(collected.files, options, 'qa-replaced')
    assert.equal(preview.canApply, true)
    assert.deepEqual(preview.updates, expected.map(path => ({ path, previousContent: fm.contents[path], content: `// ${path}\r\nqa-replaced\n` })))
    assert.deepEqual(fm.diskSnapshot(), fm.contents)
  })
}
