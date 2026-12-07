/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const marker = 'QaReturnedKey2026'
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
async function policy (path, text, expected) {
  assert.equal(state(text, path), expected, text)
  if (expected === 'block') assert.throws(() => assertPublicAIFile(path, text), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, text), expected === 'review', text)
  const files = { [path]: text, 'public.txt': 'public control' }
  const result = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa-returned',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa-returned', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.deepEqual({ ...result.files }, expected === 'block' ? { 'public.txt': 'public control' } : files)
  assert.deepEqual(result.warnings.map(w => w.path), expected === 'block' ? [path] : [])
  assert.deepEqual(result.safetyWarnings.map(w => w.path), expected === 'review' ? [path] : [])
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker))
}
const wrappers = [
  ['plain', url => url], ['list-first', url => url + ',https://rpc.ankr.com/eth'],
  ['list-last', url => 'https://rpc.ankr.com/eth,' + url],
  ['link-label', url => '[' + url + '](https://example.invalid)'],
  ['link-both', url => '[' + url + '](' + url + ')'],
  ['link-target', url => '[rpc](' + url + ')'],
  ['bold', url => '**' + url + '**'], ['italic', url => '*' + url + '*'],
  ['strike', url => '~~' + url + '~~'], ['parentheses', url => '(' + url + ').']
]
for (const [label, wrap] of wrappers) {
  for (const prefix of ['https://mainnet.infura.io/v3/', 'https://h.example/?key=', 'https://h.example/?token=']) {
    test(`returned197 ${label} ${prefix} pairs literal, reference and placeholder`, async () => {
      await policy('README.md', wrap(prefix + marker), 'review')
      for (const value of ['$API_KEY', '${API_KEY}', '${{ secrets.API_KEY }}', 'YOUR_API_KEY', '{API_KEY}']) await policy('README.md', wrap(prefix + value), 'allow')
    })
  }
}
for (const [label, text] of [
  ['YAML URL list', 'rpc_urls: https://mainnet.infura.io/v3/' + marker + ',https://rpc.ankr.com/eth'],
  ['second list URL', 'rpc_urls: https://rpc.ankr.com/eth,https://h.example/?key=' + marker],
  ['generic Google-shaped key', '[https://h.example/?key=AIzaSyQaReturned2026](https://example.invalid)'],
  ['balanced URL path', 'https://h.example/a_(b)?key=' + marker],
  ['unbalanced parenthesis in URL path', 'https://h.example/a)b?key=' + marker],
  ['unbalanced bracket in URL path', 'https://h.example/a]b?key=' + marker],
  ['IPv6 authority', 'https://[::1]/?key=' + marker],
  ['encoded comma in key', 'https://h.example/?key=' + marker + '%2Cextra'],
  ['encoded trailing marker', 'https://mainnet.infura.io/v3/' + marker + '%2A%2A']
]) test('returned197 URL boundary ' + label, () => policy('config.yml', text, 'review'))

test('returned197 key evidence uses full public values, not arbitrary public suffixes', async () => {
  for (const text of ['https://h.example/?key=value', 'https://h.example/?key=1', 'https://example.invalid/v3/' + marker, 'https://mainnet.infura.io.example.invalid/v3/' + marker]) await policy('README.md', text, 'allow')
  for (const n of [7, 8, 9]) await policy('README.md', '**https://h.example/?key=' + 'A1'.repeat(5).slice(0, n) + '**', n < 8 ? 'allow' : 'review')
  await policy('README.md', 'https://h.example/?token=${TOKEN}-' + marker, 'review')
})
for (const scheme of ['nats', 'tls', 'nats+tls', 'broker-custom', 'nats+ssh', 'redis', 'rediss', 'https']) {
  test('returned197 token-only protocol is not a public username: ' + scheme, async () => {
    await policy('application.yml', `url: ${scheme}://${marker}@host:4222`, 'review')
    await policy('application.yml', `url: ${scheme}://\${TOKEN}@host:4222`, 'allow')
    await policy('application.yml', `url: ${scheme}://host:4222`, 'allow')
  })
}
test('returned197 documented username protocols and explicit empty passwords stay public', async () => {
  for (const scheme of ['ssh', 'git+ssh', 'postgres', 'postgresql+psycopg2', 'mysql+pymysql', 'mongodb+srv', 'amqp', 'sftp']) {
    await policy('application.yml', `${scheme}://deploy@host`, 'allow')
    await policy('application.yml', `${scheme}://deploy:@host`, 'allow')
    await policy('application.yml', `${scheme}://deploy:${marker}@host`, 'review')
  }
  for (const scheme of ['redis', 'rediss', 'nats']) await policy('application.yml', `${scheme}://deploy:@host`, 'allow')
})
const dataContexts = [
  ['config.yml', x => x], ['compose.yaml', x => 'services:\n  app:\n    environment:\n      - ' + x],
  ['README.md', x => '```yaml\n' + x + '\n```'], ['settings.toml', x => x], ['settings.ini', x => x]
]
for (const [path, wrap] of dataContexts) {
  for (const spacing of ['', ' ', '  ']) {
    test(`returned220 ${path} ${spacing.length} spaces cannot execute a data value`, async () => {
      for (const value of ['`' + marker + '`', '"$(' + marker + ')"']) await policy(path, wrap('PASSWORD=' + spacing + value), 'block')
      for (const value of ['"$PASSWORD"', '"${PASSWORD}"']) await policy(path, wrap('PASSWORD=' + spacing + value), 'allow')
      // The data field owns command-looking text after a reference too.
      await policy(path, wrap('PASSWORD=' + spacing + '"$PASSWORD" node app.js'), 'block')
    })
  }
}
for (const [path, wrap] of [['run.sh', x => x], ['README.md', x => '```bash\n' + x + '\n```'], ['workflow.yml', x => 'run: ' + x], ['workflow.yaml', x => 'steps:\n  - run: |\n      ' + x]]) {
  test('returned220 real shell region preserves external references: ' + path, async () => {
    for (const source of ['PASSWORD= "$(cat /run/secrets/pw)" ./x', 'PASSWORD= "$PASSWORD" ./x', 'PASSWORD= npm start']) await policy(path, wrap(source), 'allow')
    await policy(path, wrap('PASSWORD= $(echo ' + marker + ')'), 'review')
  })
}
test('returned220 only an explicit YAML command region may execute a quoted word', async () => {
  for (const value of ['$(cat /run/secrets/pw)', '"$(cat /run/secrets/pw)"', '"$PASSWORD"']) {
    await policy('build.yml', 'run: PASSWORD=' + value + ' node app.js', 'allow')
    await policy('build.yml', 'run: PASSWORD= ' + value + ' node app.js', 'allow')
  }
  await policy('build.yml', 'PASSWORD="$(cat /run/secrets/pw)"', 'block')
  await policy('build.yml', 'PASSWORD="$(echo ' + marker + ')" node app.js', 'block')
})
for (const [path, wrap] of dataContexts.slice(0, 3)) {
  test('returned220 a command-looking suffix cannot turn YAML data into executable shell: ' + path, async () => {
    for (const value of ['"$(' + marker + ')"', '`' + marker + '`']) await policy(path, wrap('PASSWORD= ' + value + ' node app.js'), 'block')
  })
}
test('returned220 unowned YAML text is inspected without reference masking', () => {
  const text = 'env -i PASSWORD="$(' + marker + ')" node app.js'
  assert.notEqual(state(text, 'config.yml'), 'allow')
})
for (const n of [131071, 131072, 131073]) {
  test('returned197 URL tail stays within unchanged 3s budget: ' + n, () => {
    const url = require.resolve('../../../libs/remix-code-reader/src/services/credential-url.js')
    const code = `const {hasURLCredential: scan}=require(${JSON.stringify(url)}); const a=require('node:assert/strict'); for(const c of [')','*',']']) { a.equal(scan('https://h/?key=QaReturnedKey2026'+c.repeat(${n})+'x',()=>false,()=>false),true); a.equal(scan('https://h/'+c.repeat(${n})+'x',()=>false,()=>false),false) }`
    const run = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(run.error, undefined); assert.equal(run.status, 0, run.stderr)
  })
}
