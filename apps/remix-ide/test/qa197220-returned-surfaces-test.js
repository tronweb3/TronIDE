/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const ts = require('typescript')
const filename = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
const loaded = new Module(filename, module); loaded.filename = filename; loaded.paths = Module._nodeModulePaths(require('node:path').dirname(filename))
loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText, filename)
const scanner = loaded.exports
const privacyFile = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const privacyModule = new Module(privacyFile, module); privacyModule.filename = privacyFile; privacyModule.paths = Module._nodeModulePaths(require('node:path').dirname(privacyFile))
privacyModule._compile(ts.transpileModule(fs.readFileSync(privacyFile, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText, privacyFile)
const privacy = privacyModule.exports
const state = (text, sourcePath) => scanner.hasCredentialLiteral(text, { sourcePath, includeBareHex: false }) ? 'block' : scanner.hasAmbiguousCredentialExpression(text, { sourcePath }) ? 'review' : 'allow'
const setter = 'function accept(token){secret=token;}'
const invocation = 'accept(0x' + 'ab'.repeat(32) + ');'
const cross = [
  ['README.md', '```js\n' + setter + '\n```\n```js\n' + invocation + '\n```'],
  ['README.md', '```js\n' + setter + '\n```\nRun ' + invocation],
  ['README.md', 'Example:\n\n    ' + setter + '\n\nNext example:\n\n    ' + invocation],
  ['notes.rst', 'Example::\n\n    ' + setter + '\n\nNext::\n\n    ' + invocation],
  ['README.md', '`' + setter + '` and `' + invocation + '`'],
  ['generator.js', 'const declaration=`' + setter + '`; const invocation=`' + invocation + '`;'],
  ['README.md', '```js\nconst store={set value(token){secret=token;}}; store.value=0x' + 'ab'.repeat(32) + ';\n```'],
  ['README.md', '```js\n' + setter + '\n```\nconst apply=accept; apply`literal`;']
]
for (const [index, [path, text]] of cross.entries()) test('QA197220 returned cross-island provenance ' + index, () => assert.notEqual(state(text, path), 'allow'))
for (const [index, text] of ['```js\n' + setter + '\n```', '```js\nfunction one(x){secret=x;}\n```\n```js\nfunction two(y){this.password=y;}\n```'].entries()) test('QA197220 isolated declarative controls ' + index, () => assert.equal(state(text, 'README.md'), 'allow'))
const dynamic = [
  ['README.md', '```sh\nexport API_KEY="$(\n  get_from_vault\n)"\n```'],
  ['run.sh', 'export API_KEY="$(cat <<\'EOF\'\npublic dynamic example\nEOF\n)"'],
  ['README.md', 'The syntax API_KEY=\' is an explanation of quoting, not a credential value.']
]
for (const [index, [path, text]] of dynamic.entries()) test('QA220 legitimate multiline or prose is not excluded ' + index, () => assert.notEqual(state(text, path), 'block'))
for (const [index, [path, text]] of [
  ['README.md', '```sh\ncd app && PASSWORD=QaMarker2026 npm start\n```'],
  ['generator.py', 'source = """cd app && PASSWORD=QaMarker2026 npm start"""'],
  ['generator.py', 'source = """env ordinary=0 PASSWORD=QaMarker2026 npm start"""'],
  ['README.md', '```sh\nordinary=0; PASSWORD=QaMarker2026\n```'],
  ['run.sh', 'set -e; PASSWORD=QaMarker2026'],
  ['pipeline.yaml', 'run: export A=1; export API_KEY=QaMarker2026'],
  ['README.md', '`cd app || PASSWORD=QaMarker2026 npm start`'],
  ['run.sh', 'env ordinary=0 PASSWORD=QaMarker2026 npm start'],
  ['README.md', '```sh\ncd app && PASSWORD=x npm start\n```'],
  ['run.sh', 'set -e; PASSWORD="QaQuotedMarker2026" npm start'],
  ['pipeline.yaml', 'run: export A=1; export API_KEY=x']
].entries()) test('QA220 command chain never silently exports ' + index, () => assert.notEqual(state(text, path), 'allow'))
for (const bytes of [31, 32, 33]) {
  test('QA197 neutral bare value AI consent boundary ' + bytes, () => {
    const text = 'const buildDigest="' + 'ab'.repeat(bytes) + '"'
    assert.equal(privacy.assertPublicAIFile('source.js', text), bytes === 32)
  })
}
test('QA197 public0x role and normal source retain no-review controls', () => {
  assert.equal(privacy.assertPublicAIFile('role.sol', 'bytes32 constant ROLE = 0x' + 'ab'.repeat(32) + ';'), false)
  assert.equal(privacy.assertPublicAIFile('public.js', 'const value=1;'), false)
})
for (const [path, content] of [
  ['source.js', 'const buildDigest="' + 'ab'.repeat(32) + '";'],
  ['owner.js', 'const OWNER_PK="41' + 'ab'.repeat(31) + '";'],
  ['owner.json', JSON.stringify({ version: 3, crypto: { ciphertext: 'ab'.repeat(32), cipher: 'aes-128-ctr', kdf: 'scrypt' } })],
  ['metadata.js', 'secret={key:"' + 'ab'.repeat(32) + '"};']
]) {
  test('QA197 export-warning parity requires AI consent for ' + path, () => {
    assert.equal(scanner.hasCredentialLiteral(content, { sourcePath: path }), true)
    assert.equal(privacy.assertPublicAIFile(path, content), true)
  })
}

test('QA197220 ordinary error rendering is not an incomplete credential', () => {
  assert.equal(privacy.assertPublicAIFile('public.js', "const message='Error: ' + (error.message || error);"), false)
})

for (const length of [65535, 65536, 65537, 131072]) {
  test('QA197220 long quoted source stays public within original parser probe budget at ' + length, () => {
    const code = `const fs=require('node:fs'),Module=require('node:module'),path=require('node:path'),assert=require('node:assert/strict');
const file=${JSON.stringify(filename)},loaded=new Module(file);loaded.filename=file;loaded.paths=Module._nodeModulePaths(path.dirname(file));
const source=fs.readFileSync(file,'utf8').replace(/^import \\{([^}]+)\\} from '([^']+)'/gm,'const {$1}=require("$2")').replace(/^export const /gm,'const ');
loaded._compile(source+'\\nmodule.exports={hasAmbiguousCredentialExpression,hasCredentialLiteral};',file);
const head='const message="',tail='";',n=${length}-head.length-tail.length;
const text=head+'a '.repeat(Math.ceil(n/2)).slice(0,n)+tail;assert.equal(text.length,${length});
assert.equal(loaded.exports.hasCredentialLiteral(text,{sourcePath:'ordinary.js'}),false);
assert.equal(loaded.exports.hasAmbiguousCredentialExpression(text,{sourcePath:'ordinary.js'}),false);`
    const preload = process.env.TRONIDE_QA_MUTATION ? ['--require', require('node:path').resolve(__dirname, '../../../scripts/check-qa-regression-mutations.cjs')] : []
    const result = require('node:child_process').spawnSync(process.execPath, [...preload, '-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'ordinary source must not exceed the unchanged3s probe budget')
    assert.equal(result.status, 0, result.stderr)
  })
}
for (const end of ['', '\n', '\r\n']) {
  for (const text of ["The syntax API_KEY=' is an explanation of quoting, not a credential.", "API_KEY='two synthetic words"]) {
    test('QA197220 unclosed multiword review keeps line-ending policy ' + JSON.stringify([text, end]), () => assert.equal(state(text + end, 'README.md'), 'review'))
  }
}
