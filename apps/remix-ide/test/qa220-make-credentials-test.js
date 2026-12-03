/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const state = (source, sourcePath) => literal(source, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(source, { sourcePath }) ? 'review' : 'allow'
const contexts = [['Makefile', s => s], ['GNUmakefile', s => s], ['build/Makefile.local', s => s], ['README.md', s => '```makefile\n' + s + '\n```']]
for (const [path, wrap] of contexts) {
  for (const operator of ['=', ':=', '::=', ':::=', '?=', '+=']) {
    test('QA220 comment88366 Make assignment ' + path + operator, () => {
      for (const value of ['$(shell printf QaMakeLiteral2026)', '${shell printf QaMakeLiteral2026}', '$(strip $(shell echo QaMakeLiteral2026))']) {
        assert.equal(state(wrap('PASSWORD ' + operator + ' ' + value), path), 'review', value)
      }
      for (const value of ['', 'YOUR_PASSWORD', '$(EXTERNAL_PASSWORD)', '${EXTERNAL_PASSWORD}', '$(shell cat /run/secrets/password)', '$(shell printf "%s" "$$PASSWORD")']) {
        assert.equal(state(wrap('PASSWORD ' + operator + ' ' + value), path), 'allow', value)
      }
    })
  }
  for (const prefix of ['', '@', '-', '+', '-@']) {
    test('QA220 comment88366 Make recipe ' + path + prefix, () => {
      for (const name of ['TOKEN', 'PASSWORD', 'API_KEY']) {
        assert.equal(state(wrap('all:\n\t' + prefix + name + '=$$(echo QaRecipeLiteral2026) ./x'), path), 'review', name)
        assert.equal(state(wrap('all:\n\t' + prefix + name + '=$$(cat /run/secrets/password) ./x'), path), 'allow', name)
        assert.equal(state(wrap('all:\n\t' + prefix + name + '=$$(printf "%s" "$$PASSWORD") ./x'), path), 'allow', name)
      }
    })
  }
}
test('QA220 Make recipe retains ownership when command output is part of a word', () => {
  assert.equal(state('all:\n\tTOKEN=$$(echo QaRecipeLiteral2026)-suffix ./x', 'Makefile'), 'review')
  assert.equal(state('all:\n\tPUBLIC=$$(echo documentation)-suffix ./x', 'Makefile'), 'allow')
})
test('QA220 Make inspection does not turn public output or ordinary source into credentials', () => {
  for (const source of ['PUBLIC := $(shell printf documentation)', 'all:\n\t@echo documentation', 'all:\n\tPUBLIC=$$(echo documentation) ./x']) assert.equal(state(source, 'Makefile'), 'allow')
  assert.equal(state('const token="ordinary public lexer token";', 'lexer.js'), 'allow')
  assert.equal(state('password: "$(shell printf QaLiteral2026)"', 'config.yml'), 'block')
  assert.equal(state('PASSWORD="$(shell printf QaLiteral2026)"', 'run.sh'), 'allow', 'a program called shell is not the Make shell function')
})
test('QA220 Make actual AI and export consumers preserve bytes and require review', async () => {
  const cases = [
    ['Makefile', 'PASSWORD := $(shell printf QaMakeLiteral2026)', true],
    ['GNUmakefile', 'all:\n\tTOKEN=$$(echo QaRecipeLiteral2026) ./x', true],
    ['Makefile.public', 'PASSWORD := $(shell cat /run/secrets/password)', false]
  ]
  for (const [path, source, review] of cases) {
    assert.equal(assertPublicAIFile(path, source), review)
    const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'make', _captureWorkspaceMutationContext: () => ({ workspace: 'make', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { [path]: source }, skipped: [] }), openedFiles: {}, currentFile: () => path })
    assert.equal(result.files[path], source); assert.equal(result.safetyWarnings.length, review ? 1 : 0)
    if (review) assert.equal(result.safetyWarnings[0].path, path)
  }
})
test('QA220 Make assignment modifiers and target-specific context retain ownership', () => {
  for (const prefix of ['export ', 'override ', 'private ', 'all: ', 'all: export ', 'all: private ']) {
    assert.equal(state(prefix + 'PASSWORD := $(shell printf QaMakeLiteral2026)', 'Makefile'), 'review', prefix)
    assert.equal(state(prefix + 'PASSWORD := $(shell cat /run/secrets/password)', 'Makefile'), 'allow', prefix)
  }
})
test('QA220 Make variable values retain literal suffixes while recipes retain command boundaries', () => {
  for (const operator of ['=', ':=', '::=', '?=', '+=']) {
    for (const suffix of [' QaMakeSuffix2026', ' ; QaMakeSuffix2026', ' && QaMakeSuffix2026']) assert.equal(state('PASSWORD ' + operator + ' $(EXTERNAL_PASSWORD)' + suffix, 'Makefile'), 'review', operator + suffix)
    assert.equal(state('PASSWORD ' + operator + ' $(EXTERNAL_PASSWORD) # external reference', 'Makefile'), 'allow')
  }
  assert.equal(state('API_KEY=$API_KEY node app.js', 'Makefile'), 'review', 'top-level Make assignment owns the whole RHS')
  assert.equal(state('all:\n\tAPI_KEY=$$API_KEY node app.js', 'Makefile'), 'allow', 'recipe assignment ends before the executable')
})
