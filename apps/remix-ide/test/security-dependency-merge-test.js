/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const vm = require('node:vm')
const mergePath = process.env.TRONIDE_DEEPMERGE_TEST_MODULE || require.resolve('../../../libs/deepmerge-patched')
const merge = require(mergePath)
const qs = require('qs')
const poison = () => JSON.parse('{"__proto__":{"qaInheritedAdmin":true}}')
function safeResult (result) {
  assert.equal(Object.getPrototypeOf(result), Object.prototype)
  assert.equal(result.qaInheritedAdmin, undefined)
  assert.equal(Object.hasOwn(result, '__proto__'), false)
  assert.equal(Object.prototype.qaInheritedAdmin, undefined)
}
for (const placeholder of [null, undefined, false, 0, 'ordinary']) {
  test(`CVE-2026-93753: source prototype key cannot poison a ${String(placeholder)} placeholder`, () => {
    const source = { session: poison() }; const target = { session: placeholder }
    safeResult(merge(target, source).session)
    assert.equal(target.session, placeholder)
    assert.equal(Object.hasOwn(source.session, '__proto__'), true)
  })
}
for (const variant of ['null-prototype', 'own-target', 'own-both']) {
  test(`CVE-2026-93753: ${variant} cannot bypass either merge loop`, () => {
    const target = variant === 'null-prototype' ? Object.create(null) : poison()
    const source = variant === 'own-target' ? {} : poison()
    const originalPrototype = Object.getPrototypeOf(target)
    for (const clone of [true, false]) safeResult(merge(target, source, { clone }))
    assert.equal(Object.getPrototypeOf(target), originalPrototype)
  })
}
test('CVE-2026-93753: array clones and all() cannot reintroduce returned-object prototype poisoning', () => {
  safeResult(merge([], [poison()])[0])
  for (const length of [0, 1, 2]) safeResult(merge.all(Array.from({ length }, poison)))
  const result = merge.all([{ session: null }, { session: poison() }])
  safeResult(result.session)
})
test('CVE-2026-93753: forbidden own getters are ignored before reading target and source values', () => {
  let reads = 0
  const input = Object.defineProperty({}, '__proto__', { enumerable: true, get: () => { reads++; return { qaInheritedAdmin: true } } })
  safeResult(merge(input, {})); safeResult(merge(Object.create(null), input))
  assert.equal(reads, 0)
})
test('deepmerge ordinary JSON Cartesian corpus preserves upstream 4.3.1 output and input immutability', () => {
  const { values, expectedByClone } = require('./fixtures/deepmerge-4.3.1-golden.json')
  for (const clone of [true, false]) {
    const expected = expectedByClone[clone]
    assert.equal(expected.length, values.length ** 2)
    let index = 0
    for (const left of values) {
      for (const right of values) {
        const before = JSON.stringify([left, right])
        assert.deepEqual(merge(left, right, { clone }), expected[index++])
        assert.equal(JSON.stringify([left, right]), before)
      }
    }
  }
})
test('deepmerge custom arrays, custom merge, clone:false and special-value contracts remain usable', () => {
  const nested = { x: 1 }; const date = new Date(0); const regex = /qa/g
  const result = merge({}, { nested, date, regex }, { clone: false })
  assert.equal(result.nested, nested); assert.equal(result.date, date); assert.equal(result.regex, regex)
  assert.notEqual(merge({}, { nested }).nested, nested)
  const element = { $$typeof: Symbol.for('react.element'), props: { marker: 1 } }
  assert.equal(merge({}, { element }).element, element)
  const dataProperty = Object.getOwnPropertyDescriptor(merge({}, { x: 1 }), 'x')
  assert.deepEqual(dataProperty, { value: 1, writable: true, enumerable: true, configurable: true })
  assert.deepEqual(merge({ a: [1] }, { a: [2] }, { arrayMerge: (_left, right) => right }), { a: [2] })
  assert.deepEqual(merge({ a: { x: 1 } }, { a: { y: 2 } }, { customMerge: key => key === 'a' ? () => ({ overridden: true }) : undefined }), { a: { overridden: true } })
  const symbol = Symbol('__proto__'); const source = { [symbol]: { x: 1 } }
  assert.deepEqual(merge({}, source)[symbol], { x: 1 })
  const metadata = JSON.parse('{"constructor":{"prototype":{"label":"ordinary"}},"prototype":"data"}')
  const ownTarget = JSON.parse('{"constructor":{},"prototype":"old"}')
  const merged = merge(ownTarget, metadata)
  assert.deepEqual(merged, metadata)
  safeResult(merged)
})
test('deepmerge new destinations use own data writes, not inherited setters, in an isolated realm', () => {
  const context = vm.createContext({ module: { exports: {} } })
  vm.runInContext(fs.readFileSync(mergePath, 'utf8'), context)
  const observed = vm.runInContext(`
    let calls = 0;
    Object.defineProperty(Object.prototype, 'qaSetter', { configurable:true, set(){ calls++; } });
    const merge = module.exports;
    const target = JSON.parse('{"qaSetter":{"a":1}}');
    const first = merge(target, { qaSetter:{b:2} });
    const second = merge(Object.create(null), { qaSetter:{c:3} });
    JSON.stringify({calls, firstOwn:Object.hasOwn(first,'qaSetter'), secondOwn:Object.hasOwn(second,'qaSetter'), first:first.qaSetter, second:second.qaSetter});
  `, context)
  assert.deepEqual(JSON.parse(observed), { calls: 0, firstOwn: true, secondOwn: true, first: { a: 1, b: 2 }, second: { c: 3 } })
})
for (const encodeValuesOnly of [false, true]) {
  test(`CVE-2026-110816: comma serialization handles hostile elements encodeValuesOnly=${encodeValuesOnly}`, () => {
    const inputs = [
      JSON.parse('{"a":[{"toString":"x"}]}'),
      qs.parse('a[0][toString]=x', { allowPrototypes: true }),
      qs.parse('a[][b]=c', { plainObjects: true })
    ]
    for (const input of inputs) {
      let output
      assert.doesNotThrow(() => { output = qs.stringify(input, { arrayFormat: 'comma', encodeValuesOnly }) })
      assert.equal(typeof output, 'string')
      assert.equal(output.startsWith('a='), true)
    }
    assert.equal(qs.stringify({ a: [1, 2] }, { arrayFormat: 'comma', encodeValuesOnly }), encodeValuesOnly ? 'a=1,2' : 'a=1%2C2')
  })
}
test('installed consumers resolve patched deepmerge and the official fixed qs release', () => {
  const owner = path.dirname(require.resolve('@nx/jest/package.json'))
  const config = require.resolve('jest-config', { paths: [owner] })
  assert.equal(fs.realpathSync(require.resolve('deepmerge', { paths: [path.dirname(config)] })), fs.realpathSync(require.resolve('../../../libs/deepmerge-patched')))
  for (const base of [process.cwd(), path.dirname(require.resolve('express/package.json')), path.dirname(require.resolve('body-parser', { paths: [path.resolve(__dirname, '../../../libs/remix-simulator')] }))]) {
    const file = require.resolve('qs/package.json', { paths: [base] })
    assert.equal(JSON.parse(fs.readFileSync(file)).version, '6.16.1')
  }
})
test('actual Jest preset/globals normalization remains compatible with the installed local fork', async t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa259-jest-merge-')))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  fs.mkdirSync(path.join(directory, 'preset'))
  fs.writeFileSync(path.join(directory, 'preset', 'jest-preset.js'), 'module.exports = {globals:{qa:{fromPreset:1,values:[1]}}}')
  fs.writeFileSync(path.join(directory, 'jest.config.cjs'), 'module.exports = {preset:"./preset/jest-preset.js",globals:{qa:{fromProject:2,values:[2]}},testEnvironment:"node"}')
  const owner = path.dirname(require.resolve('@nx/jest/package.json'))
  const { readConfig } = require(require.resolve('jest-config', { paths: [owner] }))
  const result = await readConfig({ _: [], $0: 'qa259', config: path.join(directory, 'jest.config.cjs') }, directory)
  assert.deepEqual(result.projectConfig.globals.qa, { fromPreset: 1, fromProject: 2, values: [1, 2] })
  assert.equal(result.projectConfig.rootDir, directory)
})

test('deepmerge bounded nested input corpus never creates inherited attacker flags', () => {
  for (const depth of [0, 1, 2]) {
    for (const placeholder of [null, false, 0, '', Object.create(null)]) {
      let target = placeholder; let source = poison()
      for (let index = 0; index < depth; index++) { target = { nested: target }; source = { nested: source } }
      const targetBefore = JSON.stringify(target); const sourceBefore = JSON.stringify(source)
      let result = merge(target, source)
      for (let index = 0; index < depth; index++) result = result.nested
      safeResult(result)
      assert.equal(JSON.stringify(target), targetBefore); assert.equal(JSON.stringify(source), sourceBefore)
    }
  }
})
