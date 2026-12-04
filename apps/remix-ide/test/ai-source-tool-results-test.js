'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/Chat/index.js'), 'utf8')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

// Execute the actual producer branches without mounting React/SDKs; browser
// coverage separately exercises public settings, approvals and the tool loop.
function producer (name) {
  const start = source.indexOf(`    if (name === '${name}') {`, source.indexOf('  _executeAiTool ='))
  const end = source.indexOf("    if (name === '", start + 8)
  assert.ok(start > 0 && end > start)
  const branch = source.slice(start, end).replace("'../../services/aiFileReview.js'", JSON.stringify(require('node:url').pathToFileURL(path.resolve(__dirname, '../../../libs/remix-code-reader/src/services/aiFileReview.js')).href))
  return new AsyncFunction('name', 'input', 'createToolSuccessResult', 'assertPublicAIFile', 'isPrivateAIFile', 'const { plugin } = this.props;\n' + branch)
}

test('successful current-file and search data do not become errors based on user text', async () => {
  const { assertPublicAIFile, isPrivateAIFile } = await import('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const { createToolSuccessResult } = await import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const { canonicalizeAIToolExecutionResult } = await import('../../../libs/remix-code-reader/src/services/aiToolExecutionResult.js')
  const text = 'The device is offline; retries timed out. This is documentation.'
  const fixture = { props: { plugin: { call: async (_plugin, method) => {
    if (method === 'getCurrentFile') return 'diagnostics.txt'
    if (method === 'readFile') return text
    if (method === 'aiSearchWorkspace') return { results: [{ path: 'diagnostics.txt', line: 1, preview: text }], fileMatches: 1, scannedFiles: 1 }
    assert.fail(method)
  } } } }
  for (const name of ['read_current_file', 'search_workspace']) {
    const raw = await producer(name).call(fixture, name, { query: 'offline' }, createToolSuccessResult, assertPublicAIFile, isPrivateAIFile)
    const result = canonicalizeAIToolExecutionResult(name, raw)
    assert.equal(result.ok, true)
    assert.match(result.summary, /offline; retries timed out/)
  }
})

test('search no-match is successful data but real search failures and file errors remain failures', async () => {
  const { assertPublicAIFile, isPrivateAIFile } = await import('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
  const { createToolSuccessResult } = await import('../../../libs/remix-code-reader/src/services/aiTaskProtocol.js')
  const { canonicalizeAIToolExecutionResult } = await import('../../../libs/remix-code-reader/src/services/aiToolExecutionResult.js')
  for (const mode of ['no-match', 'engine-error', 'rejected']) {
    const fixture = { props: { plugin: { call: async () => {
      if (mode === 'rejected') throw new Error('Worker timed out')
      return mode === 'engine-error' ? { error: { message: 'Worker timed out' } } : { results: [], scannedFiles: 1 }
    } } } }
    const raw = await producer('search_workspace').call(fixture, 'search_workspace', { query: 'offline timed out' }, createToolSuccessResult, assertPublicAIFile, isPrivateAIFile)
    assert.equal(canonicalizeAIToolExecutionResult('search_workspace', raw).ok, mode === 'no-match')
  }
  const fixture = { props: { plugin: { call: async (_plugin, method) => {
    if (method === 'getCurrentFile') return 'missing.txt'
    throw new Error('No such file')
  } } } }
  await assert.rejects(producer('read_current_file').call(fixture, 'read_current_file', {}, createToolSuccessResult, assertPublicAIFile, isPrivateAIFile), /No such file/)
})
