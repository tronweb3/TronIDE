'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { hasCredentialLiteral } = require('../../../libs/remix-code-reader/src/services/credential-content.js')
const { isPrivateAIFile } = require('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { createWorkspaceBundle } = require('../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js')
const wrap = [
  ['README.md', text => '```solidity\n' + text + '\n```'],
  ['notes.md', text => '`' + text + '`'],
  ['gen.js', text => 'const source = `\n' + text + '\n`;'],
  ['gen.py', text => 'source = """\n' + text + '\n"""']
]
const inspect = (path, content, sensitive) => {
  assert.equal(hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false }), sensitive, path + ': ' + content)
  assert.equal(isPrivateAIFile(path, content), sensitive)
  if (sensitive) assert.throws(() => createWorkspaceBundle({ files: { [path]: content } }), /Credential-shaped/)
  else assert.equal(createWorkspaceBundle({ files: { [path]: content } }).files[path], content)
}
for (const [path, wrapper] of wrap) {
  test('QA197220 wrapped source stays public: ' + path, () => {
    for (const source of ['secret = keccak256(abi.encodePacked(v, salt));', 'password = getPassword();', 'password = _password', 'apiKey = process.env.API_KEY', 'password = form.get("pw").value', 'password = token;', 'secret = cond ? _a : _b;']) inspect(path, wrapper(source), false)
  })
  test('QA197220 wrapped real literal controls stay private: ' + path, () => {
    for (const source of ['password = secret', 'PASSWORD=qamarkerHunter2', 'api_key=QaMarker!#$/+=', 'password="synthetic-credential"', ...[33, 34, 35].map(n => 'ETHERSCAN_API_KEY=' + 'Q'.repeat(n))]) inspect(path, wrapper(source), true)
  })
}
test('QA197220 source expressions have no function-name allowlist or whitespace sensitivity', () => {
  for (const name of ['password', 'apiKey', 'PRIVATE_KEY', 'secret']) {
    for (const fn of ['deriveAlpha', 'deriveBeta', 'xyz_27']) {
      for (const gap of ['', ' ', '\t']) {
        for (const [path, wrapper] of wrap) inspect(path, wrapper(`${name}${gap}=${gap}${fn}(context)`), false)
      }
    }
    for (const [path, wrapper] of wrap) inspect(path, wrapper(`${name} = _${name}`), false)
  }
})
test('QA197220 source examples never hide an adjacent actual credential', () => {
  for (const [path, wrapper] of wrap) {
    for (const position of ['before', 'after']) {
      const code = wrapper('password = getPassword();')
      const credential = wrapper('apiKey = "synthetic-adjacent-credential"')
      inspect(path, position === 'before' ? credential + '\n' + code : code + '\n' + credential, true)
    }
  }
})
test('QA197220 explicit data and export assignments retain literal semantics', () => {
  for (const path of ['settings.ini', 'settings.cfg', 'settings.conf', 'config.env']) {
    for (const value of ['_password', 'deriveAlpha(context)', 'token;', 'QaMarker!#$/+=']) inspect(path, 'password=' + value, true)
  }
  for (const [path, wrapper] of wrap) inspect(path, wrapper('export password=deriveAlpha(context)'), true)
})
test('QA197220 source-looking text cannot exempt quoted credentials or data containers', () => {
  for (const [path, wrapper] of wrap) {
    for (const value of ['_password', 'getPassword()', 'token;', 'salt + pepper']) inspect(path, wrapper('password = "' + value + '"'), true)
    for (const operator of ['||', '??', 'or']) inspect(path, wrapper('password = getPassword() ' + operator + ' "synthetic-fallback"'), true)
    for (const value of ['_otherPassword', 'random_identifier', 'Q'.repeat(34)]) inspect(path, wrapper('password=' + value), true)
  }
  for (const path of ['settings.ini', 'settings.cfg', 'config.env', 'deploy.env.txt']) {
    for (const [, wrapper] of wrap) inspect(path, wrapper('password=getPassword()'), true)
  }
})
test('QA197220 many public source containers remain bounded and never hide a private tail', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const source = 'const source = `\npassword = getPassword();\n`;\n'
  const result = spawnSync(process.execPath, ['-e', `const {hasCredentialLiteral}=require(${JSON.stringify(service)}); const source=${JSON.stringify(source)}.repeat(10000); if(hasCredentialLiteral(source,{sourcePath:'gen.js'}))process.exit(2); if(!hasCredentialLiteral(source+'const apiKey="synthetic-tail";',{sourcePath:'gen.js'}))process.exit(3);`], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'wrapped source must not cause repeated suffix rescans')
  assert.equal(result.status, 0, result.stderr)
})
test('QA197220 historical ordinary expressions remain public when wrapped as examples', () => {
  for (const [path, wrapper] of wrap) {
    for (const source of ['privateKey = new Uint8Array(32)', 'password = !enabled', 'privateKey = ~value', 'password = args.password or prompt()', 'secret = salt + pepper', 'api_key = f"{a}-{b}"', 'secret = {}', 'secret = []', 'password = os.environ["PASSWORD"]', 'secret = salt+pepper;']) inspect(path, wrapper(source), false)
    for (const source of ['password = "!enabled"', 'password = "{}"', 'password = f"synthetic-static-value"']) inspect(path, wrapper(source), true)
  }
})
test('QA197220 malformed index chains cannot cause exponential source-expression backtracking', () => {
  const { spawnSync } = require('node:child_process')
  const service = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
  const script = `const {hasCredentialLiteral}=require(${JSON.stringify(service)}); for(const count of [29,30,31,10000]) { const source='const text = '+String.fromCharCode(96)+'password = obj['+'x]['.repeat(count)+'x]'; for(const invalid of [false,true]) { if(hasCredentialLiteral(source+(invalid?'!':'')+String.fromCharCode(96),{sourcePath:'gen.js'})!==invalid)process.exit(2); } }`
  const result = spawnSync(process.execPath, ['-e', script], { timeout: 3000, encoding: 'utf8' })
  assert.equal(result.error?.code, undefined, 'each bracket access must have a disjoint boundary, including malformed tails')
  assert.equal(result.status, 0, result.stderr)
})
