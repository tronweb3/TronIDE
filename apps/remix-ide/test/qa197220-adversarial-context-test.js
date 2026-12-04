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
const marker = 'QaAdversarialKey2026'
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
async function policy (path, text, expected) {
  assert.equal(state(text, path), expected, text)
  if (expected === 'block') assert.throws(() => assertPublicAIFile(path, text), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, text), expected === 'review', text)
  const files = { [path]: text, 'public.txt': 'public control' }
  const result = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa-adversarial',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa-adversarial', generation: 1 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.deepEqual({ ...result.files }, expected === 'block' ? { 'public.txt': 'public control' } : files)
  assert.deepEqual(result.warnings.map(w => w.path), expected === 'block' ? [path] : [])
  assert.deepEqual(result.safetyWarnings.map(w => w.path), expected === 'review' ? [path] : [])
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(marker))
}

// R1: adding a public link must not erase a credential elsewhere, nor turn a
// complete external reference into a credential. Expectations come from the
// disclosure contract, not the URL tokenizer's particular delimiters.
const neighbours = [
  ['adjacent Markdown targets', url => '[public](https://example.invalid)[rpc](' + url + ')'],
  ['first Markdown target', url => '[rpc](' + url + ')[public](https://example.invalid)'],
  ['parenthesized list', url => '(https://example.invalid)(' + url + ')'],
  ['first parenthesized URL', url => '(' + url + ')(https://example.invalid)'],
  ['semicolon list', url => 'https://example.invalid;' + url],
  ['first semicolon URL', url => url + ';https://example.invalid'],
  ['nested URL', url => 'https://example.invalid?next=' + url],
  ['nested URL after reference', url => 'https://example.invalid?token=${TOKEN}&next=' + url]
]
for (const [label, wrap] of neighbours) {
  test('adversarial197 ' + label, async () => {
    for (const prefix of ['https://mainnet.infura.io/v3/', 'https://h.example/?token=']) {
      await policy('README.md', wrap(prefix + marker), 'review')
      for (const value of ['${API_KEY}', 'YOUR_API_KEY']) await policy('README.md', wrap(prefix + value), 'allow')
    }
  })
}
for (const wrap of [url => url, url => '[rpc](' + url + ')', url => "const endpoint = '" + url + "'", url => '[public](https://example.invalid)[rpc](' + url + ')']) {
  test('adversarial197 network-path references in wrapper ' + String(wrap), async () => {
    for (const url of ['//user:' + marker + '@example.invalid/', '//mainnet.infura.io/v3/' + marker, '//h.example/?token=' + marker]) await policy('README.md', wrap(url), 'review')
    for (const url of ['//user:${PASSWORD}@example.invalid/', '//mainnet.infura.io/v3/${API_KEY}', '//h.example/?token=${TOKEN}', '//[::1]/public', '//example.invalid/path']) await policy('README.md', wrap(url), 'allow')
  })
}
test('adversarial197 public comments, paths and nested URLs remain public', async () => {
  for (const text of ['// a normal source comment', 'const path = "assets//icons/public.svg"', 'https://example.invalid/a//b', 'https://example.invalid?next=https://other.invalid/path', 'https://[::1]/a_(b)?token=${TOKEN}']) await policy('README.md', text, 'allow')
})
for (const n of [131071, 131072, 131073]) {
  test('adversarial197 many URL starts remain within the existing 3s budget: ' + n, () => {
    const url = require.resolve('../../../libs/remix-code-reader/src/services/credential-url.js')
    const code = `const {hasURLCredential:scan}=require(${JSON.stringify(url)}); const a=require('node:assert/strict'); for(const unit of ['https://h/?next=', '[x](https://h/)', '//h/ ']) { const text=unit.repeat(Math.ceil(${n}/unit.length)).slice(0,${n}); a.equal(scan(text,()=>false,()=>false),false); a.equal(scan(text+' https://mainnet.infura.io/v3/${marker}',()=>false,()=>false),true) }`
    const run = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(run.error, undefined); assert.equal(run.status, 0, run.stderr)
  })
}

// R3: execution semantics, not field names or a Dockerfile extension, decide
// whether $(...) is an external source. Each dangerous case has a real-shell
// counterpart and a public variable-reference counterpart where supported.
for (const directive of ['ENV', 'ARG', 'ONBUILD ENV']) {
  test('adversarial220 Docker data cannot execute ' + directive, async () => {
    for (const value of ['"$(' + marker + ')"', '`' + marker + '`', '"' + marker + '"']) await policy('Dockerfile', 'FROM node\n' + directive + ' PASSWORD=' + value, 'block')
    for (const value of ['"$DB_PASSWORD"', '${DB_PASSWORD}']) await policy('Dockerfile', 'FROM node\n' + directive + ' PASSWORD=' + value, 'allow')
  })
}
test('adversarial220 Docker multiple values and continuations retain data ownership', async () => {
  for (const text of ['ENV A=1 PASSWORD="$(' + marker + ')"', 'ENV PASSWORD "$(' + marker + ')"', 'ENV A=1 \\\n  PASSWORD="$(' + marker + ')"']) await policy('Dockerfile', 'FROM node\n' + text, 'block')
})
test('adversarial220 Docker RUN options do not turn exec argv into shell', async () => {
  const prefix = 'FROM node\nRUN --mount=type=secret,id=pw --network=none '
  await policy('Dockerfile', prefix + JSON.stringify(['mysql', '--password=$(' + marker + ')']), 'block')
  await policy('Dockerfile', prefix + 'PASSWORD="$(cat /run/secrets/pw)" node app.js', 'allow')
})
test('adversarial220 Docker inline shell scripts retain their execution boundary', async () => {
  for (const quote of ['', "'", '"']) {
    const prefix = 'FROM node\nRUN <<' + quote + 'EOF' + quote + '\n'
    await policy('Dockerfile', prefix + 'PASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF', 'allow')
    await policy('Dockerfile', prefix + 'PASSWORD="' + marker + '" node app.js\nEOF', 'block')
    await policy('Dockerfile', prefix + 'PASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF\nENV PASSWORD="$(' + marker + ')"', 'block')
  }
})
for (const directive of ['RUN', 'CMD', 'ENTRYPOINT', 'ONBUILD RUN', 'HEALTHCHECK CMD']) {
  test('adversarial220 Docker shell and exec forms differ: ' + directive, async () => {
    await policy('Dockerfile', 'FROM node\n' + directive + ' PASSWORD="$(cat /run/secrets/pw)" node app.js', 'allow')
    for (const value of ['$DB_PASSWORD', '$(cat /run/secrets/pw)', '$(' + marker + ')']) {
      const text = 'FROM node\n' + directive + ' ' + JSON.stringify(['mysql', '--password=' + value])
      assert.notEqual(state(text, 'Dockerfile'), 'allow', text)
    }
    await policy('Dockerfile', 'FROM node\n' + directive + ' ' + JSON.stringify(['sh', '-c', 'PASSWORD="$(cat /run/secrets/pw)" node app.js']), 'allow')
  })
}
for (const name of ['command', 'entrypoint']) {
  test('adversarial220 Compose ' + name + ' requires explicit shell execution', async () => {
    const document = value => 'services:\n  app:\n    image: test\n    ' + name + ': ' + value
    for (const value of [JSON.stringify(['mysql', '--password=$(' + marker + ')']), "['mysql', '--password=$(" + marker + ")']", 'mysql --password="$(' + marker + ')"']) await policy('compose.yaml', document(value), 'block')
    for (const value of [JSON.stringify(['mysql', '--password=${DB_PASSWORD}']), "['mysql', '--password=$DB_PASSWORD']", 'mysql --password="$DB_PASSWORD"']) await policy('compose.yaml', document(value), 'allow')
    await policy('compose.yaml', document(JSON.stringify(['sh', '-c', 'PASSWORD="$(cat /run/secrets/pw)" node app.js'])), 'allow')
    await policy('compose.yaml', document(JSON.stringify(['sh', '-c', 'PASSWORD="$$DB_PASSWORD" node app.js'])), 'allow')
    await policy('compose.yaml', document(JSON.stringify(['sh', '-c', 'PASSWORD="$$(cat /run/secrets/pw)" node app.js'])), 'allow')
    assert.notEqual(state(document(JSON.stringify(['sh', '-c', "PASSWORD='$$(" + marker + ")' node app.js"])), 'compose.yaml'), 'allow')
    await policy('compose.yaml', document("sh -c 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'"), 'allow')
    for (const header of ['|', '>']) {
      await policy('compose.yaml', document(header + '\n      mysql --password="$(' + marker + ')"'), 'block')
      await policy('compose.yaml', document(header + '\n      mysql --password="$DB_PASSWORD"'), 'allow')
    }
    await policy('compose.yaml', document('\n      - mysql\n      - "--password=$(' + marker + ')"'), 'block')
    await policy('compose.yaml', document('\n      - mysql\n      - "--password=${DB_PASSWORD}"'), 'allow')
    await policy('compose.yaml', document('\n      - sh\n      - -c\n      - \'PASSWORD="$(cat /run/secrets/pw)" node app.js\''), 'allow')
  })
}

// R4: YAML 1.2.2 permits indentation 1..9, before or after chomping.
// Equivalent scalar headers must not change credential classification.
for (const indicator of ['|', '>']) {
  for (const digit of ['', '1', '2', '5', '8', '9']) {
    const headers = [...new Set([indicator + digit, indicator + digit + '-', indicator + '-' + digit, indicator + digit + '+', indicator + '+' + digit])]
    test('adversarial220 YAML scalar header ' + indicator + (digit || 'implicit'), async () => {
      const padding = ' '.repeat(Number(digit || 2))
      for (const header of headers) {
        for (const suffix of ['', ' # command']) {
          await policy('build.yml', 'run: ' + header + suffix + '\n' + padding + 'PASSWORD="$(cat /run/secrets/pw)" node app.js', 'allow')
          await policy('build.yml', 'run: ' + header + suffix + '\n' + padding + 'PASSWORD="' + marker + '" node app.js', 'block')
        }
      }
    })
  }
}
test('adversarial220 invalid YAML headers or insufficient indentation cannot acquire shell exemptions', async () => {
  for (const header of ['|0', '|10', '>0', '>10', '|2-+', '|22']) await policy('build.yml', 'run: ' + header + '\n  PASSWORD="$(cat /run/secrets/pw)" node app.js', 'block')
  await policy('build.yml', 'run: |2\n PASSWORD="$(cat /run/secrets/pw)" node app.js', 'block')
  await policy('build.yml', 'steps:\n  - run: |2\n      PASSWORD="$(cat /run/secrets/pw)" node app.js', 'allow')
  await policy('build.yml', 'run: |2\n  echo public\nPASSWORD="$(' + marker + ')"', 'block')
})

// R5: Compose interpolates YAML values after YAML quoting is removed; shell
// single quotes do not interpolate. Quoting alone must not change the oracle.
for (const path of ['compose.yaml', 'docker-compose.override.yml', 'custom.yml']) {
  test('adversarial220 Compose quoted environment references ' + path, async () => {
    for (const value of ['$DB_PASSWORD', '${DB_PASSWORD}', '${DB_PASSWORD:-}', '${DB_PASSWORD:?required}']) {
      for (const quote of ["'", '"', '']) await policy(path, 'services:\n  app:\n    environment:\n      PASSWORD: ' + quote + value + quote, 'allow')
      for (const quote of ["'", '"']) await policy(path, 'services:\n  app:\n    environment:\n      - ' + quote + 'PASSWORD=' + value + quote, 'allow')
    }
    for (const value of ['$$DB_PASSWORD', '$?', '${DB_PASSWORD}-' + marker, '${DB_PASSWORD:-' + marker + '}', '$(' + marker + ')']) {
      for (const quote of ["'", '"']) {
        const text = 'services:\n  app:\n    environment:\n      PASSWORD: ' + quote + value + quote
        assert.notEqual(state(text, path), 'allow', text)
      }
    }
  })
}
test('adversarial220 shell single quotes and non-Compose data do not gain interpolation', async () => {
  await policy('run.sh', "PASSWORD='$DB_PASSWORD' node app.js", 'block')
  await policy('config.yml', "PASSWORD: '$DB_PASSWORD'", 'block')
  await policy('compose.yaml', "services:\n  app:\n    environment:\n      PASSWORD: '$(" + marker + ")'", 'block')
})
test('adversarial220 Compose documentation keeps the same YAML semantics', async () => {
  for (const body of ["environment:\n      PASSWORD: '$DB_PASSWORD'", 'command: ["mysql", "--password=${DB_PASSWORD}"]']) await policy('README.md', '```yaml\nservices:\n  app:\n    ' + body + '\n```', 'allow')
  await policy('README.md', '```yaml\nservices:\n  app:\n    command: ["mysql", "--password=$(' + marker + ')"]\n```', 'block')
})
