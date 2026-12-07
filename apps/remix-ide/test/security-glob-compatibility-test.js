/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { pathToFileURL, fileURLToPath } = require('node:url')
const Module = require('node:module')
const root = path.resolve(__dirname, '../../..')
// Make the existing in-memory mutation gate cover native ESM/CJS loaders too.
// This hook is absent from ordinary regression runs and production code.
if (process.env.TRONIDE_QA_MUTATION) {
  assert.equal(typeof Module.registerHooks, 'function')
  Module.registerHooks({
    load (url, context, nextLoad) {
      const loaded = nextLoad(url, context)
      if (url.startsWith('file:') && /\/libs\/(minimatch-patched|glob10-patched|glob13-patched)\//.test(url) && url.endsWith('.js')) return { ...loaded, source: fs.readFileSync(fileURLToPath(url), 'utf8') }
      return loaded
    }
  })
}
const directory = name => path.join(root, 'libs', name)
const esm = file => import(pathToFileURL(file).href)

for (const entry of ['commonjs', 'esm']) {
  const load = () => entry === 'commonjs' ? require(directory('minimatch-patched')) : esm(path.join(directory('minimatch-patched'), 'dist/esm/index.js'))
  test(`private minimatch ${entry} keeps escaped filenames literal`, async () => {
    const { minimatch, escape, unescape } = await load()
    for (const windowsPathsNoEscape of [false, true]) {
      const options = { windowsPathsNoEscape, magicalBraces: true }
      for (const name of ['!draft', '#notes', 'draft{a,b}']) {
        const pattern = escape(name, options)
        assert.equal(unescape(pattern, options), name)
        assert.equal(minimatch(name, pattern, options), true)
        assert.equal(minimatch('drafta', pattern, options), false)
      }
    }
    const name = 'section\\notes'
    assert.equal(minimatch(name + '.js', escape(name) + '.{js,ts}', { platform: 'linux' }), true)
  })
  for (const cap of [63, 64, 65]) {
    test(`private minimatch ${entry} expansion cap ${cap}`, async () => {
      const { Minimatch } = await load()
      const mm = new Minimatch(Array(7).fill('**/../a/b').join('/'), { optimizationLevel: 2, braceExpandMax: cap })
      assert.equal(mm.set.length, cap)
    })
  }
  for (const count of [999, 1000, 1001]) {
    test(`private minimatch ${entry} pairwise boundary ${count}`, async () => {
      const { Minimatch } = await load(); const mm = new Minimatch('x'); let compared = 0
      mm.partsMatch = () => { compared++; return false }
      const input = Array.from({ length: count }, (_, i) => ['p' + i])
      assert.deepEqual(mm.secondPhasePreProcess(input), input)
      assert.equal(compared, count > 1000 ? 0 : count * (count - 1) / 2)
    })
  }
  for (const count of [99999, 100000, 100001]) {
    test(`private minimatch ${entry} default ceiling existing ${count}`, async () => {
      const { Minimatch } = await load(); const mm = new Minimatch('x')
      const input = Array.from({ length: count - 1 }, () => ['plain']); input.push(['**', '..', 'a', 'b'])
      assert.equal(mm.firstPhasePreProcess(input).length, count < 100000 ? count + 1 : count)
    })
  }
  test(`private minimatch ${entry} preserves ordinary matches and RegExp APIs`, async () => {
    const { Minimatch, makeRe } = await load(); const mm = new Minimatch('**/../a/b/**/../c/d', { optimizationLevel: 2 })
    assert.equal(mm.set.length, 4)
    assert.equal(mm.match('../a/b/../c/d'), true); assert.equal(mm.match('x/a/b/y/c/d'), true); assert.equal(mm.match('.x/a/b/y/c/d'), false)
    assert.ok(makeRe('**/*.sol') instanceof RegExp); assert.equal(makeRe('**/*.sol').test('contracts/A.sol'), true)
    assert.equal(typeof Minimatch.prototype.matchOne, 'function'); assert.ok(new Minimatch('*.sol').set[0][0] instanceof RegExp)
  })
}

for (const version of [3, 5]) {
  const mm = require(directory(`minimatch${version}-reviewed`))
  test(`private legacy minimatch ${version} has no affected optimization phase`, () => {
    assert.equal(typeof mm.escape, 'undefined')
    assert.equal(typeof mm.Minimatch.prototype.firstPhasePreProcess, 'undefined')
    assert.equal(typeof mm.Minimatch.prototype.secondPhasePreProcess, 'undefined')
    for (const cap of [63, 64, 65]) assert.equal(new mm.Minimatch(Array(7).fill('**/../a/b').join('/'), { optimizationLevel: 2, braceExpandMax: cap }).set.length, 1)
  })
  test(`private legacy minimatch ${version} retains callable defaults braces and regex`, () => {
    assert.equal(typeof mm, 'function'); assert.equal(mm('contracts/A.sol', '**/*.{sol,vy}'), true)
    assert.equal(mm('contracts/.A.sol', '**/*.sol'), false); assert.equal(mm.defaults({ dot: true })('contracts/.A.sol', '**/*.sol'), true)
    assert.deepEqual(mm.braceExpand('file{1..3}.sol'), ['file1.sol', 'file2.sol', 'file3.sol'])
    assert.ok(mm.makeRe('**/*.sol') instanceof RegExp); assert.equal(mm.makeRe('**/*.sol').test('contracts/A.sol'), true)
    assert.equal(new mm.Minimatch('*.sol').matchOne(['A.sol'], new mm.Minimatch('*.sol').set[0], false), true)
  })
}

function fixture (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-glob-regression-')); const files = []
  function create (folder, depth) {
    fs.writeFileSync(path.join(folder, 'x.txt'), 'fixture'); files.push(path.relative(dir, path.join(folder, 'x.txt')))
    if (depth) for (let i = 0; i < 3; i++) { const child = path.join(folder, 'd' + i); fs.mkdirSync(child); create(child, depth - 1) }
  }
  create(dir, 3)
  t.after(() => {
    for (const name of fs.readdirSync(dir, { recursive: true }).sort((a, b) => b.length - a.length)) {
      const file = path.join(dir, name)
      if (fs.lstatSync(file).isDirectory()) fs.rmdirSync(file); else fs.unlinkSync(file)
    }
    fs.rmdirSync(dir)
  })
  return { dir, files: files.sort() }
}
const entries = [
  ['10 cjs', () => require(directory('glob10-patched'))],
  ['10 esm', () => esm(path.join(directory('glob10-patched'), 'dist/esm/index.js'))],
  ['13 bundled cjs', () => require(directory('glob13-patched'))],
  ['13 bundled esm', () => esm(path.join(directory('glob13-patched'), 'dist/esm/index.min.js'))],
  ['13 raw cjs', () => require(path.join(directory('glob13-patched'), 'dist/commonjs/index.js'))],
  ['13 raw esm', () => esm(path.join(directory('glob13-patched'), 'dist/esm/index.js'))]
]
for (const format of ['commonjs', 'esm']) {
  test(`private glob 13 ${format} uses the default brace budget for ignores`, async () => {
    const file = path.join(directory('glob13-patched'), 'dist', format, 'ignore.js')
    const { Ignore } = format === 'commonjs' ? require(file) : await esm(file)
    assert.equal(new Ignore([], {}).mmopts.braceExpandMax, 10_000)
  })
}
for (const [entry, load] of entries) {
  test(`private glob ${entry} anchors absolute exclusions to the chosen root`, async t => {
    const glob = await load(); const { dir, files } = fixture(t)
    const actual = glob.globSync('**/*.txt', { cwd: dir, root: dir, ignore: ['/d0/**'] })
    assert.deepEqual(actual.sort(), files.filter(file => file.split(path.sep)[0] !== 'd0'))
  })
  if (entry.startsWith('13 ')) {
    test(`private glob ${entry} applies the caller's brace limit to ignores`, async t => {
      const glob = await load()
      const { dir } = fixture(t)
      const opts = { cwd: dir, ignore: 'd{0,1,2}/x.txt' }
      assert.deepEqual(glob.globSync('d*/x.txt', opts), [])
      assert.deepEqual(glob.globSync('d*/x.txt', { ...opts, braceExpandMax: 2 }), ['d2/x.txt'])
    })
  }
  test(`private glob ${entry} normal promise stream and sync agree`, async t => {
    const glob = await load(); const { dir, files } = fixture(t)
    assert.deepEqual((await glob.glob('**/*.txt', { cwd: dir })).sort(), files)
    assert.deepEqual(glob.globSync('**/*.txt', { cwd: dir }).sort(), files)
    const streamed = []; for await (const file of glob.globStream('**/*.txt', { cwd: dir })) streamed.push(file)
    assert.deepEqual(streamed.sort(), files)
  })
  for (const mode of ['promise', 'stream']) {
    test(`private glob ${entry} abort ${mode} stops new directory reads`, { timeout: 5000 }, async t => {
      const glob = await load(); const { dir } = fixture(t); const controller = new AbortController(); const reason = new Error('Owned fixture cancelled')
      let reads = 0; let afterAbort = 0; let pending = 0
      const counted = {
        ...fs,
        readdir (...args) {
          reads++; if (controller.signal.aborted) afterAbort++; pending++
          const cb = args.pop()
          fs.readdir(...args, (error, files) => { pending--; if (reads === 1) controller.abort(reason); cb(error, files) })
        }
      }
      const options = { cwd: dir, fs: counted, signal: controller.signal }
      if (mode === 'promise') await assert.rejects(glob.glob('**/*.txt', options), error => error === reason)
      else {
        await new Promise((resolve, reject) => {
          const stream = glob.globStream('**/*.txt', options); stream.on('data', () => {})
          stream.once('error', error => error === reason ? resolve() : reject(error)); stream.once('end', () => reject(new Error('Cancelled stream must not succeed')))
        })
      }
      for (let i = 0; i < 400; i++) {
        if (!pending) break
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert.equal(pending, 0); assert.equal(afterAbort, 0); assert.equal(reads, 1)
    })
  }
  test(`private glob ${entry} pre-aborted requests perform no traversal`, async t => {
    const glob = await load(); const { dir } = fixture(t); const controller = new AbortController(); const reason = new Error('Already cancelled'); controller.abort(reason)
    let reads = 0; const counted = { ...fs, readdir (...args) { reads++; return fs.readdir(...args) }, readdirSync (...args) { reads++; return fs.readdirSync(...args) } }
    await assert.rejects(glob.glob('**/*.txt', { cwd: dir, signal: controller.signal, fs: counted }), error => error === reason)
    assert.throws(() => glob.globSync('**/*.txt', { cwd: dir, signal: controller.signal, fs: counted }), error => error === reason)
    assert.equal(reads, 0)
  })
}

test('private glob copies retain exact source provenance and reviewed classifications', () => {
  const { verifySources, classify } = require('../../../scripts/check-private-glob-advisories.cjs')
  const records = verifySources(); assert.equal(records.length, 5)
  const current = {
    minimatch: records.find(record => record.folder === 'minimatch-patched').advisoryReviews,
    glob: records.find(record => record.folder === 'glob13-patched').advisoryReviews
  }
  const result = classify(current, records); assert.equal(result.filter(row => row.disposition === 'not_affected').length, 2)
  assert.equal(result.filter(row => row.disposition === 'backported').length, 3)
  assert.deepEqual(result.map(row => row.advisories), [
    [], [], ['GHSA-g3hv-75wg-m249', 'GHSA-c859-jr93-m5j4'],
    ['GHSA-3g3m-2fjr-6pw4', 'GHSA-c6wh-w8c3-cv3g'], ['GHSA-3g3m-2fjr-6pw4', 'GHSA-qxr8-q827-836c', 'GHSA-c6wh-w8c3-cv3g']
  ])
  const missing = records.map(record => record.folder === 'glob13-patched' ? { ...record, advisoryReviews: [] } : record)
  assert.throws(() => classify({ glob: [current.glob[0]] }, missing), /Missing review for affected version/)
  assert.throws(() => classify({ ...current, minimatch: [{ url: 'https://github.com/advisories/GHSA-new-unreviewed' }] }, records), /New upstream advisory/)
  assert.throws(() => classify({ ...current, glob: [{ ...current.glob[0], severity: 'high' }] }, records), /metadata changed/)
  for (const malformed of [null, [], { minimatch: {} }, { minimatch: [{}] }, { unexpected: [] }]) assert.throws(() => classify(malformed, records))
})

test('private minimatch review accepts the November 4 advisory correction and rejects unreviewed drift', () => {
  const { verifySources, classify } = require('../../../scripts/check-private-glob-advisories.cjs')
  // Publisher GHSA-g3hv-75wg-m249, independently read from npm bulk on 2026-11-05.
  // Do not derive this fixture from the pin it is intended to verify.
  const corrected = {
    id: 1244623,
    url: 'https://github.com/advisories/GHSA-g3hv-75wg-m249',
    title: 'minimatch has potential denial of service via globparts amplification',
    severity: 'moderate',
    vulnerable_versions: '>=7.0.0 <11.0.1'
  }
  const records = verifySources().filter(record => record.upstream.name === 'minimatch')
  assert.deepEqual(classify({ minimatch: [corrected] }, records).map(row => [row.version, row.disposition]), [
    ['3.1.4', 'not_affected'], ['5.1.8', 'not_affected'], ['10.2.4', 'backported']
  ])
  for (const drift of [{ id: 1244012 }, { vulnerable_versions: '<11.0.1' }, { severity: 'high' }, { title: 'Different vulnerability details' }]) {
    assert.throws(() => classify({ minimatch: [{ ...corrected, ...drift }] }, records), /metadata changed/)
  }
  assert.throws(() => classify({ minimatch: [{ ...corrected, url: 'https://github.com/advisories/GHSA-new-unreviewed' }] }, records), /New upstream advisory/)
})

test('private dependency copies preserve installed coverage filtering and glob CLI', async t => {
  const { createRequire } = require('node:module'); const { execFileSync } = require('node:child_process')
  const transform = createRequire(require.resolve('@jest/transform')); const babel = createRequire(transform.resolve('babel-plugin-istanbul'))
  const excludeRequire = createRequire(babel.resolve('test-exclude'))
  assert.equal(fs.realpathSync(excludeRequire.resolve('minimatch')), path.join(directory('minimatch3-reviewed'), 'minimatch.js'))
  for (const name of ['glob10-patched', 'glob13-patched']) {
    const consumer = createRequire(path.join(directory(name), 'package.json'))
    assert.equal(fs.realpathSync(consumer.resolve('minimatch')), path.join(directory('minimatch-patched'), 'dist/commonjs/index.js'))
  }
  const { dir, files } = fixture(t); const TestExclude = babel('test-exclude')
  const exclude = new TestExclude({ cwd: dir, extension: ['.txt'], include: ['**/*.txt'], exclude: ['**/d0/**'] })
  const expected = files.filter(file => !file.split(path.sep).includes('d0'))
  assert.deepEqual(exclude.globSync().sort(), expected)
  assert.deepEqual((await exclude.glob()).sort(), expected)
  assert.deepEqual(require(path.join(directory('glob10-patched'), 'package.json')).bin, { glob: './dist/esm/bin.mjs' }, 'scoping the private package must not rename its CLI')
  const cli = path.join(directory('glob10-patched'), 'dist/esm/bin.mjs')
  const output = execFileSync(process.execPath, [cli, '--cwd', dir, '**/*.txt'], { encoding: 'utf8', timeout: 5000 })
  assert.deepEqual(output.trim().split('\n').sort(), files)
})

test('installed legacy tools retain callback, sync and streamed file selection', async t => {
  const { dir, files } = fixture(t)
  const tapeRequire = Module.createRequire(require.resolve('tape/package.json'))
  const glob = tapeRequire('glob')
  const pattern = '**/*.txt'
  const options = { cwd: dir, nodir: true, ignore: ['d0/**'] }
  const wanted = files.filter(file => file.split(path.sep)[0] !== 'd0')
  assert.deepEqual(glob.sync(pattern, options).sort(), wanted)
  const matches = await new Promise((resolve, reject) => {
    glob(pattern, options, (error, result) => error ? reject(error) : resolve(result))
  })
  assert.deepEqual(matches.sort(), wanted)
  assert.equal(glob.hasMagic('d{0,1}/x.txt'), true)

  const gulp = require('gulp')
  const streamed = await new Promise((resolve, reject) => {
    const names = []
    gulp.src([pattern, '!d0/**'], { cwd: dir, read: false })
      .on('data', file => names.push(file.relative))
      .on('error', reject).on('end', () => resolve(names))
  })
  assert.deepEqual(streamed.sort(), wanted)
})

test('the linter resolved by remix-tabs still enforces directory exclusions', t => {
  const { dir } = fixture(t)
  for (const name of ['a.js', 'd0/skip.js']) fs.writeFileSync(path.join(dir, name), 'var example = 1\n')
  fs.writeFileSync(path.join(dir, '.eslintignore'), 'd0/\n')
  const tabs = Module.createRequire(require.resolve('remix-tabs/package.json'))
  const standard = Module.createRequire(tabs.resolve('standard/package.json'))
  const { ESLint } = standard('eslint')
  const lint = new ESLint({ cwd: dir, useEslintrc: false, overrideConfig: { rules: { semi: ['error', 'always'] } } })
  return lint.lintFiles('**/*.js').then(results => {
    assert.deepEqual(results.map(f => path.relative(dir, f.filePath)), ['a.js'])
    assert.equal(results[0].messages[0].ruleId, 'semi')
  })
})
