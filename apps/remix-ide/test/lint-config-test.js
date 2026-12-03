const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { ESLint } = require('eslint')
const parser = require('@typescript-eslint/parser')
const semver = require('semver')

const root = path.resolve(__dirname, '../../..')
const aiRoot = 'libs/remix-code-reader/src'
const lint = new ESLint({ cwd: root })

test('ordinary JS and TS lint do not construct the root TypeScript program', async () => {
  for (const file of ['apps/remix-ide/src/app/udapp/run-tab.js', 'libs/remix-ui/settings/src/lib/remix-ui-settings.tsx']) {
    const config = await lint.calculateConfigForFile(file)
    assert.ok(!config.parserOptions.project, 'syntax lint must not load the unbounded root tsconfig')
    assert.ok(!config.parserOptions.projectService)
    const parsed = parser.parseForESLint('const value = 1\n', {
      ...config.parserOptions,
      filePath: path.join(root, file),
      loc: true,
      range: true
    })
    assert.equal(parsed.services.program, null)
  }
})

test('ordinary lint still reports formatting errors without type information', async () => {
  const [result] = await lint.lintText('const value=1;\n', { filePath: 'apps/remix-ide/src/lint-config-fixture.js' })
  assert.ok(result.messages.some(message => message.ruleId === 'space-infix-ops'))
  assert.ok(result.messages.some(message => message.ruleId === 'semi'))
})

test('AI lint detects conditional Hooks and missing dependencies', async () => {
  const [invalid] = await lint.lintText(`import { useEffect } from 'react'
function Example ({ enabled, label }) {
  if (enabled) useEffect(() => { console.log(label) }, [])
  return null
}
`, { filePath: `${aiRoot}/components/LintFixture.jsx` })
  assert.ok(invalid.messages.some(message => message.ruleId === 'react-hooks/rules-of-hooks'))
  assert.ok(invalid.messages.some(message => message.ruleId === 'react-hooks/exhaustive-deps'))
  assert.ok(invalid.messages.every(message => !message.message.includes('Definition for rule')))

  const [valid] = await lint.lintText(`import { useEffect } from 'react'
function Example ({ label }) {
  useEffect(() => { console.log(label) }, [label])
  return null
}
`, { filePath: `${aiRoot}/components/LintFixture.jsx` })
  assert.deepEqual(valid.messages, [])
})

test('the library lint target covers AI source, including services and generated corpus', async () => {
  const project = JSON.parse(fs.readFileSync(path.join(root, 'libs/remix-code-reader/project.json'), 'utf8'))
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.match(pkg.scripts['lint:libs'], /--projects=[^\s]*\bremix-code-reader\b/)
  assert.equal(project.targets.lint.executor, '@nx/eslint:lint')
  const results = await lint.lintFiles(project.targets.lint.options.lintFilePatterns)
  const actual = results.map(result => path.relative(root, result.filePath)).sort()
  const files = []
  const visit = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`
      if (entry.isDirectory()) visit(file)
      else if (/\.(js|jsx|cjs|mjs|ts|tsx)$/.test(file) && !file.endsWith('.d.ts') && file !== `${aiRoot}/fonts/iconfont.js`) files.push(file)
    }
  }
  visit(aiRoot)
  assert.deepEqual(actual, files.sort())
  // The iconfont script is a vendor-minified SVG asset, not handwritten source.
  assert.equal(await lint.isPathIgnored(`${aiRoot}/fonts/iconfont.js`), true)
  const corpus = results.find(result => result.filePath.endsWith('/aiTronDocsCorpus.js'))
  assert.ok(corpus)
  assert.deepEqual(corpus.messages, [], 'JSON-style generated source should lint without reformatting its generator output')
})

test('the pinned TypeScript, ESLint and parser/plugin versions are supported together', () => {
  const parserPackage = require('@typescript-eslint/parser/package.json')
  const pluginPackage = require('@typescript-eslint/eslint-plugin/package.json')
  assert.equal(parserPackage.version, pluginPackage.version)
  for (const pkg of [parserPackage, pluginPackage]) {
    assert.ok(semver.satisfies(require('typescript/package.json').version, pkg.peerDependencies.typescript))
    assert.ok(semver.satisfies(require('eslint/package.json').version, pkg.peerDependencies.eslint))
    assert.ok(semver.satisfies(process.version, pkg.engines.node))
  }
})
