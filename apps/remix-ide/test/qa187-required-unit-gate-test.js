/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../../..')
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const scripts = JSON.parse(read('package.json')).scripts
const required = [
  'qa287288-scoped-privacy-test.js',
  'qa197220-returned-nov12-test.js',
  'qa197220-context-loop-nov12-test.js',
  'qa220286-credential-policy-test.js',
  'qa189-task-entry-contract-test.js',
  'workspace-provider-safety-test.js',
  'app-permission-wiring-test.js',
  'permission-authorization-regression-test.js',
  'ai-model-routing-test.js',
  'ai-tool-execution-result-test.js',
  'qa187-required-unit-gate-test.js'
]

test('QA187 required unit gate selects all new and previously omitted files without an optional shell branch', () => {
  const command = scripts['test:qa187-unit-gaps']
  assert.equal(typeof command, 'string')
  const words = command.trim().split(/\s+/)
  assert.deepEqual(words.slice(0, 3), ['node', '--test', '--test-concurrency=1'], 'run isolated test files with the real Node runner')
  const files = words.slice(3)
  assert.ok(files.every(file => /^apps\/remix-ide\/test\/[a-z0-9-]+-test\.js$/.test(file)), 'no skip filters, shell fallback or optional command can bypass a test')
  assert.equal(new Set(files).size, files.length, 'each file executes once')
  for (const file of required) assert.ok(files.includes('apps/remix-ide/test/' + file), 'required regression file: ' + file)
  for (const file of files) assert.ok(fs.statSync(path.join(root, file)).isFile(), file)
})

test('QA187 unit gate is unconditional in frontend integrity', () => {
  const frontend = scripts['test:frontend-integrity']
  assert.ok(frontend.startsWith('pnpm test:qa187-unit-gaps && '), 'a failed supplemental unit gate stops frontend integrity')
  assert.ok(!frontend.includes('||'), 'frontend integrity does not swallow test failures')
})
