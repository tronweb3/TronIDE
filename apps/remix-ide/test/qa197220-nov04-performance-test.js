'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const ciModuleUrl = pathToFileURL(require.resolve('../../../libs/remix-code-reader/src/services/credential-ci.js')).href
const shellModulePath = require.resolve('../../../libs/remix-code-reader/src/services/credential-shell.js')
const modulePath = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
for (const bytes of [1100000, 2300000]) {
  test('QA220 Nov04 CR-only incomplete quotes remain inside original 3s budget: ' + bytes, () => {
    const script = `const assert=require('node:assert/strict');const {hasCredentialLiteral:l,hasAmbiguousCredentialExpression:a}=require(${JSON.stringify(modulePath)});const cr=String.fromCharCode(13),quote=String.fromCharCode(34);const row='password='+quote+'ordinary prose'+cr;const source=row.repeat(Math.ceil(${bytes}/row.length)).slice(0,${bytes});assert.equal(source.length,${bytes});assert.equal(l(source,{sourcePath:'notes.md',includeBareHex:false}),false);assert.equal(a(source,{sourcePath:'notes.md'}),true);assert.equal(l(source+cr+'password='+quote+'qa-synthetic-tail'+quote,{sourcePath:'notes.md',includeBareHex:false}),true)`
    const result = spawnSync(process.execPath, ['-e', script], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'original 3s source privacy budget')
    assert.equal(result.status, 0, result.stderr)
  })
}
test('QA220 Nov04 invalid code islands avoid repeated unmatched-signature suffix scans', () => {
  const script = `const assert=require('node:assert/strict');const {hasBindingEffects}=require(require('node:path').join(require('node:path').dirname(${JSON.stringify(modulePath)}),'credential-bound-parameters.js'));const source='function f( '.repeat(5000);assert.ok(source.length<65536);for(let i=0;i<9;i++)assert.equal(hasBindingEffects(source),true)`
  const result = spawnSync(process.execPath, ['-e', script], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'original 3s source privacy budget')
  assert.equal(result.status, 0, result.stderr)
})
for (const [name, sourcePath, line, prefix] of [
  ['LF documentation', 'notes.md', '\n', ''],
  ['CR shell', 'script.sh', '\r', ''],
  ['CRLF open shell fence', 'notes.md', '\r\n', '```sh\n']
]) {
  test('QA220 blank-line shell discovery stays inside original 3s budget: ' + name, () => {
    // Keep the source read visible to the mutation runner. Modules imported
    // from a data URL need absolute URLs for their dependencies.
    const script = `
      (async () => {
        const assert = require('node:assert/strict')
        const source = require('node:fs').readFileSync(${JSON.stringify(shellModulePath)}, 'utf8')
        const moduleSource = source.replace("'./credential-ci.js'", JSON.stringify(${JSON.stringify(ciModuleUrl)}))
        const { prepareShellContent } = await import('data:text/javascript;base64,' + Buffer.from(moduleSource).toString('base64'))
        const text = ${JSON.stringify(prefix)} + ${JSON.stringify(line)}.repeat(550000)
        const prepare = content => prepareShellContent(content, ${JSON.stringify(sourcePath)}, name => /password/i.test(name), value => value.length > 0)
        const result = prepare(text)
        assert.equal(result.review, false)
        assert.ok(result.text.includes(${JSON.stringify(line)}))
        assert.equal(prepare(text + ${JSON.stringify('PASSWORD=qa-synthetic-tail npm start\n' + (prefix ? '```' : ''))}).review, true)
      })().catch(error => { console.error(error); process.exitCode = 1 })
    `
    const result = spawnSync(process.execPath, [...(process.env.TRONIDE_QA_MUTATION ? ['--require', require.resolve('../../../scripts/check-qa-regression-mutations.cjs')] : []), '-e', script], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'original 3s source privacy budget includes shell discovery\n' + result.stderr)
    assert.equal(result.status, 0, result.stderr)
  })
}
