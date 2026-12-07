'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { rewriteWorkspaceImports, addWorkspaceSources } = require('../src/app/tabs/runTab/model/tronbox-sources')

test('TronBox receives relative imports for local remappings, including aliases and nested files', () => {
  const files = {
    'src/Main.sol': 'import {Lib as L} from "@lib/Lib.sol"; // import "@lib/Missing.sol";\ncontract Main {}',
    'lib/Lib.sol': 'library Lib {}'
  }
  const result = rewriteWorkspaceImports(files, '@lib/=lib/\r\n')
  assert.equal(result['src/Main.sol'], files['src/Main.sol'].replace('"@lib/Lib.sol"', '"../lib/Lib.sol"'))
  assert.equal(files['src/Main.sol'].includes('"@lib/Lib.sol"'), true, 'never mutates the workspace snapshot')
})

test('longest remapping prefix and context match are respected', () => {
  const result = rewriteWorkspaceImports({
    'src/Main.sol': 'import "lib/deep/A.sol"; import "lib/B.sol";',
    'common/B.sol': 'library B {}',
    'special/A.sol': 'library A {}',
    'fallback/A.sol': 'library Fallback {}'
  }, 'lib/=common/\nlib/deep/=fallback/\nsrc/:lib/deep/=special/')
  assert.equal(result['src/Main.sol'], 'import "../special/A.sol"; import "../common/B.sol";')
})

test('unbundled remapping targets fail visibly, ordinary imports stay unchanged', () => {
  assert.throws(() => rewriteWorkspaceImports({ 'Main.sol': 'import "r5/Lib.sol";' }, 'r5/=missing/'), /not included.*missing\/Lib.sol/)
  assert.deepEqual(rewriteWorkspaceImports({ 'Main.sol': 'import "./Lib.sol";', 'Lib.sol': 'library Lib {}' }, ''), { 'Main.sol': 'import "./Lib.sol";', 'Lib.sol': 'library Lib {}' })
})

async function exportSources (sources, buffers = {}) {
  const files = { 'contracts/Migrations.sol': 'contract Migrations {}' }
  await addWorkspaceSources(files, {
    openedFiles: Object.fromEntries(Object.keys(buffers).map(path => [path, {}])),
    editor: { get: path => buffers[path] },
    fileProviderOf: () => ({
      copyFolderToJson: async (_, visit) => {
        for (const [path, content] of Object.entries(sources)) visit({ path: '/' + path, content })
      }
    })
  })
  return files
}

test('TronBox includes imported tests dependencies transitively, but not unrelated test suites', async () => {
  const sources = {
    'ExportEntry.sol': 'import {ExportHelper} from "./tests/ExportHelper.sol"; contract ExportEntry {}',
    'tests/ExportHelper.sol': 'import "./nested/Leaf.sol"; library ExportHelper {}',
    'tests/nested/Leaf.sol': 'import "../ExportHelper.sol"; library Leaf {}',
    'tests/Unrelated_test.sol': 'import "remix_tests.sol"; contract ExportEntry {}'
  }
  const files = await exportSources(sources)
  for (const file of ['ExportEntry.sol', 'tests/ExportHelper.sol', 'tests/nested/Leaf.sol']) {
    assert.equal(files['contracts/' + file], sources[file], file + ' is required by the current source closure')
  }
  assert.equal(files['contracts/tests/Unrelated_test.sol'], undefined)
})

test('TronBox resolves remapped test dependencies with the same context and longest-prefix rules', async () => {
  const files = await exportSources({
    'src/Main.sol': 'import "@helpers/deep/Helper.sol"; contract Main {}',
    'tests/context/Helper.sol': 'import "./Leaf.sol"; library Helper {}',
    'tests/context/Leaf.sol': 'library Leaf {}',
    'tests/fallback/Helper.sol': 'library Helper {}',
    'remappings.txt': '@helpers/=tests/\n@helpers/deep/=tests/fallback/\nsrc/:@helpers/deep/=tests/context/'
  })
  assert.equal(files['contracts/src/Main.sol'], 'import "../tests/context/Helper.sol"; contract Main {}')
  assert.equal(files['contracts/tests/context/Helper.sol'], 'import "./Leaf.sol"; library Helper {}')
  assert.equal(files['contracts/tests/context/Leaf.sol'], 'library Leaf {}')
  assert.equal(files['contracts/tests/fallback/Helper.sol'], undefined)
})

test('TronBox dependency selection and exported bytes use current editor buffers, not saved imports', async () => {
  const files = await exportSources({
    'Main.sol': 'import "./tests/Old.sol"; contract Main {}',
    'tests/Old.sol': 'library Old {}',
    'tests/Current.sol': 'library Current {}',
    'tests/Leaf.sol': 'library Leaf {}'
  }, {
    'Main.sol': 'import "./tests/Current.sol"; contract Main {}',
    'tests/Current.sol': 'import "./Leaf.sol"; library Current {}'
  })
  assert.equal(files['contracts/Main.sol'], 'import "./tests/Current.sol"; contract Main {}')
  assert.equal(files['contracts/tests/Current.sol'], 'import "./Leaf.sol"; library Current {}')
  assert.equal(files['contracts/tests/Leaf.sol'], 'library Leaf {}')
  assert.equal(files['contracts/tests/Old.sol'], undefined)
})

test('TronBox does not admit generated, IDE-only, external or traversal sources through tests imports', async () => {
  const excluded = ['flattened', '.deps', 'artifacts', 'build', 'node_modules', '.git', '..']
  const sources = {
    'Main.sol': 'import "./tests/Helper.sol"; import "./old-export/tests/Stale.sol"; contract Main {}',
    'tests/Helper.sol': excluded.map(dir => 'import "./' + dir + '/Hidden.sol";').join('\n') + '\nlibrary Helper {}',
    'old-export/tests/Stale.sol': 'library Stale {}',
    'old-export/tronide-export.json': '{}'
  }
  for (const dir of excluded) sources['tests/' + dir + '/Hidden.sol'] = 'library Hidden {}'
  const files = await exportSources(sources)
  assert.equal(files['contracts/tests/Helper.sol'], sources['tests/Helper.sol'])
  assert.equal(files['contracts/old-export/tests/Stale.sol'], undefined)
  for (const dir of excluded) assert.equal(files['contracts/tests/' + dir + '/Hidden.sol'], undefined)
})

test('TronBox keeps contract identity and scaffold safeguards for included test dependencies', async () => {
  await assert.rejects(exportSources({
    'Main.sol': 'import "./tests/Twin.sol"; contract Twin {}',
    'tests/Twin.sol': 'contract Twin {}'
  }), /Duplicate contract name "Twin"/)
  const files = await exportSources({
    'contracts/Main.sol': 'contract Main {}',
    'tests/Unrelated.sol': 'contract Main {}'
  })
  assert.deepEqual(Object.keys(files).sort(), ['contracts/Main.sol', 'contracts/Migrations.sol'])
  await assert.rejects(exportSources({ 'contracts/Migrations.sol': 'contract Other {}' }), /does not declare the Migrations contract/)
})
