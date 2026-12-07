'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync, execFileSync } = require('node:child_process')
const { packageRemixd, bundleRuntime } = require('../../../scripts/package-remixd.cjs')
const root = path.resolve(__dirname, '../../..')
const fixture = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa200-package-test-'))
  const built = path.join(dir, 'built'); fs.mkdirSync(path.join(built, 'src/bin'), { recursive: true })
  fs.writeFileSync(path.join(built, 'src/bin/remixd.js'), '#!/usr/bin/env node\nconsole.log("synthetic helper")\n')
  fs.writeFileSync(path.join(built, 'src/origins.json'), '{"data":[]}')
  fs.writeFileSync(path.join(built, 'src/index.js'), 'module.exports = {}\n')
  fs.writeFileSync(path.join(built, 'src/index.js.map'), 'must not be packaged')
  fs.writeFileSync(path.join(built, 'src/index.ts'), 'must not be packaged')
  fs.writeFileSync(path.join(built, 'README.md'), 'Synthetic package fixture')
  return { dir, built, output: path.join(dir, 'release') }
}

test('QA200 release tarball contains a runnable bin, runtime dependencies and exact build identity, not build-machine artifacts', () => {
  const f = fixture(); const sha = 'a'.repeat(40)
  const result = packageRemixd({ root, built: f.built, output: f.output, sha })
  const listed = spawnSync('tar', ['-tzf', result.archive], { encoding: 'utf8' })
  assert.equal(listed.status, 0, listed.stderr)
  assert.match(listed.stdout, /package\/src\/bin\/remixd\.js/)
  assert.doesNotMatch(listed.stdout, /package\/src\/[^\n]*(?:\.map|(?<!\.d)\.ts)\n|\.git\//)
  const manifest = JSON.parse(spawnSync('tar', ['-xOzf', result.archive, 'package/package.json'], { encoding: 'utf8' }).stdout)
  assert.equal(manifest.name, '@tronide/remixd')
  assert.equal(manifest.version, require('../../../package.json').version)
  assert.equal(manifest.private, true, 'artifact distribution does not imply npm publishing authorization')
  assert.equal(manifest.bin['tronide-remixd'], './src/bin/remixd.js')
  assert.equal(manifest.tronideBuild, sha)
  assert.equal(manifest.dependencies.tslib, '2.8.1')
  assert.deepEqual(manifest.scripts, {})
  const checksums = fs.readFileSync(path.join(f.output, 'SHA256SUMS'), 'utf8')
  assert.match(checksums, /^[a-f0-9]{64} {2}tronide-remixd\.tgz\n$/)
  const extracted = path.join(f.dir, 'extracted'); fs.mkdirSync(extracted)
  assert.equal(spawnSync('tar', ['-xzf', result.archive, '-C', extracted]).status, 0)
  const entry = path.join(extracted, 'package/src/bin/remixd.js')
  assert.ok(fs.statSync(entry).mode & 0o111)
  const run = spawnSync(process.execPath, [entry], { cwd: os.tmpdir(), encoding: 'utf8', env: { PATH: process.env.PATH, NODE_PATH: '' } })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /synthetic helper/)
  const inventory = JSON.parse(fs.readFileSync(path.join(extracted, 'package/runtime-inventory.json'), 'utf8'))
  assert.ok(inventory.some(item => item.name === 'braces' && item.version === '3.0.4-tronide.0'), 'the existing local security patch must remain bundled')
  const before = fs.readFileSync(result.archive)
  assert.throws(() => packageRemixd({ root, built: f.built, output: f.output, sha }), /already exists/)
  assert.deepEqual(fs.readFileSync(result.archive), before)
})

test('QA200 missing compiled CLI fails before publishing a partial release', () => {
  const f = fixture(); fs.unlinkSync(path.join(f.built, 'src/bin/remixd.js'))
  assert.throws(() => packageRemixd({ root, built: f.built, output: f.output, sha: 'b'.repeat(40) }), /Missing compiled helper/)
  assert.equal(fs.existsSync(path.join(f.output, 'tronide-remixd.tgz')), false)
})

test('QA200 runtime closure preserves scoped dependencies and cycles without linking back to the checkout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa200-runtime-'))
  const source = path.join(dir, 'source'); fs.mkdirSync(source)
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ dependencies: { '@qa/alpha': '1' } }))
  for (const [name, dependencies] of [['@qa/alpha', { beta: '1' }], ['beta', { '@qa/alpha': '1' }]]) {
    const folder = path.join(source, 'node_modules', name); fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0', dependencies }))
    fs.writeFileSync(path.join(folder, 'index.js'), 'module.exports = ' + JSON.stringify(name))
  }
  const destination = path.join(dir, 'bundled'); fs.mkdirSync(destination)
  assert.equal(bundleRuntime(source, destination).length, 2)
  const alpha = path.join(destination, 'node_modules/@qa/alpha')
  const beta = path.join(alpha, 'node_modules/beta')
  assert.equal(fs.realpathSync(path.join(beta, 'node_modules/@qa/alpha')), fs.realpathSync(alpha))
  assert.ok(fs.realpathSync(beta).startsWith(fs.realpathSync(destination) + path.sep))
  assert.equal(require(alpha), '@qa/alpha')
})

for (const kind of ['clean', 'modified', 'staged', 'untracked', 'ignored output']) {
  test('QA250 #120 helper exact-SHA packaging checks the actual Git checkout: ' + kind, () => {
    const { assertCleanCheckout } = require('../../../scripts/package-remixd.cjs')
    assert.equal(typeof assertCleanCheckout, 'function', 'the CLI must share this actual checkout guard')
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'qa250-package-git-'))
    const git = (...args) => execFileSync('git', args, { cwd: checkout, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_AUTHOR_NAME: 'QA fixture', GIT_AUTHOR_EMAIL: 'qa@example.invalid', GIT_COMMITTER_NAME: 'QA fixture', GIT_COMMITTER_EMAIL: 'qa@example.invalid' } })
    git('init', '--initial-branch=codex/qa250-package-fixture'); fs.writeFileSync(path.join(checkout, '.gitignore'), 'build/\n'); fs.writeFileSync(path.join(checkout, 'helper.ts'), 'original source'); git('add', '.'); git('commit', '-m', 'test: initialize isolated package fixture')
    if (kind === 'modified' || kind === 'staged') fs.writeFileSync(path.join(checkout, 'helper.ts'), 'new source')
    if (kind === 'staged') git('add', 'helper.ts')
    if (kind === 'untracked') {
      fs.writeFileSync(path.join(checkout, 'new helper\nfile.ts'), 'uncommitted source')
      // Execute the byte-exact real CLI at an isolated root. Missing compiled
      // files must not be reached before its untracked-source refusal.
      fs.mkdirSync(path.join(checkout, 'scripts'))
      fs.writeFileSync(path.join(checkout, 'scripts/package-remixd.cjs'), fs.readFileSync(path.join(root, 'scripts/package-remixd.cjs')))
    }
    if (kind === 'ignored output') { fs.mkdirSync(path.join(checkout, 'build')); fs.writeFileSync(path.join(checkout, 'build', 'helper.js'), 'generated') }
    const before = git('status', '--porcelain=v1', '-z', '--untracked-files=all')
    if (kind === 'clean' || kind === 'ignored output') assert.doesNotThrow(() => assertCleanCheckout(checkout))
    else assert.throws(() => assertCleanCheckout(checkout), /tracked and untracked changes/)
    if (kind === 'untracked') {
      const result = spawnSync(process.execPath, [path.join(checkout, 'scripts/package-remixd.cjs'), '--output', path.join(checkout, 'release')], { encoding: 'utf8' })
      assert.equal(result.status, 1)
      assert.match(result.stderr, /tracked and untracked changes/)
      assert.equal(fs.existsSync(path.join(checkout, 'release')), false)
    }
    assert.deepEqual(git('status', '--porcelain=v1', '-z', '--untracked-files=all'), before, 'checking must not alter or clean source')
  })
}
