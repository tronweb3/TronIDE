/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const cases = [
  ['url-network-plain', 'README.md', '//mainnet.infura.io/v3/QaSecondReview2026', 'review'],
  ['url-network-plain-reference', 'README.md', '//mainnet.infura.io/v3/${INFURA_KEY}', 'allow'],
  ['url-network-bold', 'README.md', '**//mainnet.infura.io/v3/QaSecondReview2026**', 'review'],
  ['url-network-bold-reference', 'README.md', '**//mainnet.infura.io/v3/${INFURA_KEY}**', 'allow'],
  ['url-network-italic', 'README.md', '_//mainnet.infura.io/v3/QaSecondReview2026_', 'review'],
  ['url-network-italic-reference', 'README.md', '_//mainnet.infura.io/v3/${INFURA_KEY}_', 'allow'],
  ['url-network-link', 'README.md', '[rpc](//mainnet.infura.io/v3/QaSecondReview2026)', 'review'],
  ['url-network-link-reference', 'README.md', '[rpc](//mainnet.infura.io/v3/${INFURA_KEY})', 'allow'],
  ['url-nested-token-absolute', 'config.js', "const endpoint = 'https://api.example.invalid/?token=https://example.invalid/QaSecondReview2026'", 'review'],
  ['url-nested-public-absolute', 'config.js', "const endpoint = 'https://api.example.invalid/?next=https://example.invalid/QaSecondReview2026'", 'allow'],
  ['url-nested-token-network', 'config.js', "const endpoint = 'https://api.example.invalid/?token=//example.invalid/QaSecondReview2026'", 'review'],
  ['url-nested-public-network', 'config.js', "const endpoint = 'https://api.example.invalid/?next=//example.invalid/QaSecondReview2026'", 'allow'],
  ['url-plain-token', 'config.js', "const endpoint = 'https://api.example.invalid/?token=QaSecondReview2026'", 'review'],
  ['url-adjacent-fixed', 'README.md', '[public](https://example.invalid)[rpc](https://mainnet.infura.io/v3/QaSecondReview2026)', 'review'],
  ['env-plain', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: $DB_PASSWORD', 'allow'],
  ['env-semicolon', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: $DB_PASSWORD ;QaSecondReview2026', 'block'],
  ['env-hash-comment', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: $DB_PASSWORD # public comment', 'allow'],
  ['env-quoted-semicolon', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: "$DB_PASSWORD ;QaSecondReview2026"', 'block'],
  ['env-continuation-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD:\n        QaSecondReview2026', 'block'],
  ['yaml-continuation-literal', 'config.yml', 'PASSWORD:\n  QaSecondReview2026', 'block'],
  ['env-block-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: |-\n        QaSecondReview2026', 'block'],
  ['env-continuation-reference', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD:\n        $DB_PASSWORD', 'allow'],
  ['yaml-continuation-reference', 'config.yml', 'PASSWORD:\n  $DB_PASSWORD', 'allow'],
  ['env-block-reference', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: |-\n        $DB_PASSWORD', 'allow'],
  ['env-flow-reference', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment: { PASSWORD: '$DB_PASSWORD' }", 'allow'],
  ['env-list-comment-reference', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'PASSWORD=$DB_PASSWORD' # public comment", 'allow'],
  ['env-flow-literal', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment: { PASSWORD: 'QaSecondReview2026' }", 'block'],
  ['env-list-comment-literal', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'PASSWORD=QaSecondReview2026' # public comment", 'block'],
  ['argv-flow-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    command: ["mysql","--password=${DB_PASSWORD}"]', 'allow'],
  ['argv-flow-comment-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    command: ["mysql","--password=${DB_PASSWORD}"] # launch', 'allow'],
  ['argv-list-comment-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    command: \n      - mysql\n      - "--password=${DB_PASSWORD}" # credential input', 'allow'],
  ['argv-flow-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    command: ["mysql","--password=$(QaSecondReview2026)"]', 'block'],
  ['argv-flow-comment-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    command: ["mysql","--password=$(QaSecondReview2026)"] # launch', 'protected'],
  ['argv-list-comment-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    command: \n      - mysql\n      - "--password=$(QaSecondReview2026)" # credential input', 'protected'],
  ['docker-direct-heredoc-ref', 'Dockerfile', 'FROM node\nRUN <<EOF\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF', 'allow'],
  ['docker-explicit-heredoc-ref', 'Dockerfile', 'FROM node\nRUN <<EOF bash\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF', 'allow'],
  ['docker-direct-heredoc-literal', 'Dockerfile', 'FROM node\nRUN <<EOF\nPASSWORD="QaSecondReview2026" node app.js\nEOF', 'block'],
  ['docker-explicit-heredoc-literal', 'Dockerfile', 'FROM node\nRUN <<EOF bash\nPASSWORD="QaSecondReview2026" node app.js\nEOF', 'block'],
  ['env-nested-fallback-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: ${DB_PASSWORD:-${FALLBACK_PASSWORD}}', 'allow'],
  ['env-nested-fallback-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      PASSWORD: ${DB_PASSWORD:-QaSecondReview2026}', 'protected'],
  ['docker-exec-literal-control', 'Dockerfile', 'FROM node\nRUN ["mysql","--password=$(QaSecondReview2026)"]', 'block'],
  ['docker-shell-reference-control', 'Dockerfile', 'FROM node\nRUN ["sh","-c","PASSWORD=\\"$(cat /run/secrets/pw)\\" node app.js"]', 'allow'],
  ['yaml-run-header-control', 'workflow.yml', 'run: |2\n  PASSWORD="$(cat /run/secrets/pw)" node app.js', 'allow'],
  ['list-PASSWORD-plain-sq-literal', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'PASSWORD=QaSecondReview2026'", 'block'],
  ['list-PASSWORD-plain-sq-ref', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'PASSWORD=$DB_PASSWORD'", 'allow'],
  ['list-PASSWORD-plain-dq-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "PASSWORD=QaSecondReview2026"', 'block'],
  ['list-PASSWORD-plain-dq-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "PASSWORD=$DB_PASSWORD"', 'allow'],
  ['list-PASSWORD-comment-sq-literal', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'PASSWORD=QaSecondReview2026' # public comment", 'block'],
  ['list-PASSWORD-comment-sq-ref', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'PASSWORD=$DB_PASSWORD' # public comment", 'allow'],
  ['list-PASSWORD-comment-dq-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "PASSWORD=QaSecondReview2026" # public comment', 'block'],
  ['list-PASSWORD-comment-dq-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "PASSWORD=$DB_PASSWORD" # public comment', 'allow'],
  ['list-password-plain-sq-literal', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'password=QaSecondReview2026'", 'block'],
  ['list-password-plain-sq-ref', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'password=$DB_PASSWORD'", 'allow'],
  ['list-password-plain-dq-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "password=QaSecondReview2026"', 'block'],
  ['list-password-plain-dq-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "password=$DB_PASSWORD"', 'allow'],
  ['list-password-comment-sq-literal', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'password=QaSecondReview2026' # public comment", 'block'],
  ['list-password-comment-sq-ref', 'compose.yaml', "services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - 'password=$DB_PASSWORD' # public comment", 'allow'],
  ['list-password-comment-dq-literal', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "password=QaSecondReview2026" # public comment', 'block'],
  ['list-password-comment-dq-ref', 'compose.yaml', 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    environment:\n      - "password=$DB_PASSWORD" # public comment', 'allow']
]
async function policy (id, path, content, expected) {
  const literal = hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false })
  const state = literal ? 'block' : hasAmbiguousCredentialExpression(content, { sourcePath: path }) ? 'review' : 'allow'
  if (expected === 'protected') assert.notEqual(state, 'allow', id)
  else assert.equal(state, expected, id)
  if (state === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, content), state === 'review')
  const files = { [path]: content, 'public.txt': 'public control' }
  const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa-loop', _captureWorkspaceMutationContext: () => ({ workspace: 'qa-loop', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }), openedFiles: {}, currentFile: () => path })
  assert.deepEqual({ ...result.files }, state === 'block' ? { 'public.txt': 'public control' } : files)
  assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [path] : [])
  assert.deepEqual(result.safetyWarnings.map(w => w.path), state === 'review' ? [path] : [])
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes('QaSecondReview2026'))
}
for (const [id, path, content, expected] of cases) test('loop197220 ' + id, () => policy(id, path, content, expected))
// Independent round 2: cross syntax/layout boundaries after the first repair.
const round2 = [
  [
    'url-italic-query',
    'README.md',
    '_//example.invalid/?token=${TOKEN}_',
    'allow'
  ],
  [
    'url-italic-query-literal',
    'README.md',
    '_//example.invalid/?token=QaLoop2026_',
    'review'
  ],
  [
    'yaml-flow-multiline-ref',
    'compose.yaml',
    "services:\n  app:\n    environment: {\n      PASSWORD: '$DB_PASSWORD',\n      PUBLIC: yes\n    }",
    'allow'
  ],
  [
    'yaml-flow-multiline-literal',
    'compose.yaml',
    "services:\n  app:\n    environment: {\n      PASSWORD: 'QaLoop2026',\n      PUBLIC: yes\n    }",
    'block'
  ],
  [
    'yaml-flow-argv-ref',
    'compose.yaml',
    "services: {app: {command: [mysql, '--password=$DB_PASSWORD']}}",
    'allow'
  ],
  [
    'yaml-flow-argv-literal',
    'compose.yaml',
    "services: {app: {command: [mysql, '--password=$(QaLoop2026)']}}",
    'block'
  ],
  [
    'yaml-env-flow-list-ref',
    'compose.yaml',
    "services: {app: {environment: ['PASSWORD=$DB_PASSWORD']}}",
    'allow'
  ],
  [
    'yaml-env-flow-list-literal',
    'compose.yaml',
    "services: {app: {environment: ['PASSWORD=QaLoop2026']}}",
    'block'
  ],
  [
    'yaml-continuation-sibling',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD:\n        $DB_PASSWORD\n      API_KEY: QaLoop2026',
    'block'
  ],
  [
    'yaml-continuation-after-text',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: $DB_PASSWORD\n        QaLoop2026',
    'block'
  ],
  [
    'yaml-block-hash-literal',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: |-\n        $DB_PASSWORD #QaLoop2026',
    'block'
  ],
  [
    'yaml-map-semicolon-braced',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD} ;QaLoop2026',
    'block'
  ],
  [
    'yaml-map-hash-quoted',
    'compose.yaml',
    "services:\n  app:\n    environment:\n      PASSWORD: '$DB_PASSWORD #QaLoop2026'",
    'block'
  ],
  [
    'yaml-nested-alternative-ref',
    'compose.yaml',
    "services:\n  app:\n    environment:\n      PASSWORD: '${A:+${B:-$C}}'",
    'allow'
  ],
  [
    'yaml-nested-alternative-literal',
    'compose.yaml',
    "services:\n  app:\n    environment:\n      PASSWORD: '${A:+${B:-QaLoop2026}}'",
    'protected'
  ],
  [
    'docker-heredoc-prefix-ref',
    'Dockerfile',
    "FROM node\nRUN bash <<'EOF'\nPASSWORD=\"$(cat /run/secrets/pw)\" node app.js\nEOF",
    'allow'
  ],
  [
    'docker-heredoc-prefix-literal',
    'Dockerfile',
    "FROM node\nRUN bash <<'EOF'\nPASSWORD=\"QaLoop2026\" node app.js\nEOF",
    'block'
  ],
  [
    'docker-heredoc-sibling-literal',
    'Dockerfile',
    "FROM node\nRUN <<'EOF' /bin/bash -e\nPASSWORD=\"$(cat /run/secrets/pw)\" node app.js\nEOF\nENV PASSWORD=\"$(QaLoop2026)\"",
    'block'
  ],
  [
    'docker-heredoc-python',
    'Dockerfile',
    "FROM python\nRUN <<'EOF'\n#!/usr/bin/env python\nPASSWORD=\"$DB_PASSWORD\"\nEOF",
    'block'
  ],
  [
    'yaml-argv-block-hash',
    'compose.yaml',
    "services:\n  app:\n    command: |-\n      mysql '--password=$DB_PASSWORD #QaLoop2026'",
    'block'
  ]
]
for (const row of round2) test('loop197220 round2 ' + row[0], () => policy(...row))

// Round 3: nested execution context and syntax failure budget.
const round3 = [
  [
    'flow-child-shell-ref',
    'compose.yaml',
    "services: {app: {command: [sh, -c, 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js']}}",
    'allow'
  ],
  [
    'flow-child-shell-literal',
    'compose.yaml',
    "services: {app: {command: [sh, -c, 'PASSWORD=\"QaLoop2026\" node app.js']}}",
    'block'
  ],
  [
    'flow-run-ref',
    'build.yml',
    "steps: [{run: 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'}]",
    'allow'
  ],
  [
    'flow-run-literal',
    'build.yml',
    "steps: [{run: 'PASSWORD=\"QaLoop2026\" node app.js'}]",
    'block'
  ],
  [
    'flow-script-ref',
    'build.yml',
    "build: {script: ['PASSWORD=\"$(cat /run/secrets/pw)\" node app.js']}",
    'allow'
  ],
  [
    'flow-script-literal',
    'build.yml',
    "build: {script: ['PASSWORD=\"QaLoop2026\" node app.js']}",
    'block'
  ],
  [
    'flow-map-literal-sibling',
    'compose.yaml',
    "services: {app: {environment: {PASSWORD: '$DB_PASSWORD', API_KEY: 'QaLoop2026'}}}",
    'block'
  ],
  [
    'block-comment-list-ref',
    'compose.yaml',
    "services:\n  app:\n    command:\n      - mysql\n      # explanatory only\n      - '--password=$DB_PASSWORD'",
    'allow'
  ],
  [
    'block-comment-list-literal',
    'compose.yaml',
    "services:\n  app:\n    command:\n      - mysql\n      # explanatory only\n      - '--password=QaLoop2026'",
    'block'
  ],
  [
    'multiline-flow-command-ref',
    'compose.yaml',
    "services:\n  app:\n    command: [mysql,\n      '--password=${DB_PASSWORD}', # comment\n      'public']",
    'allow'
  ],
  [
    'multiline-flow-command-literal',
    'compose.yaml',
    "services:\n  app:\n    command: [mysql,\n      '--password=QaLoop2026', # comment\n      'public']",
    'block'
  ],
  [
    'flow-malformed-literal',
    'compose.yaml',
    "services: {app: {command: [mysql, '--password=$(QaLoop2026)']}",
    'protected'
  ]
]
for (const row of round3) test('loop197220 round3 ' + row[0], () => policy(...row))

// Round 4: equivalent script layouts, sibling ownership, data heredocs and required-error semantics.
const round4 = [
  [
    'script-flow-root-ref',
    'build.yml',
    "build:\n  script: ['PASSWORD=\"$(cat /run/secrets/pw)\" node app.js']",
    'allow'
  ],
  [
    'script-flow-root-literal',
    'build.yml',
    "build:\n  script: ['PASSWORD=\"QaLoop2026\" node app.js']",
    'block'
  ],
  [
    'script-block-list-ref',
    'build.yml',
    "build:\n  script:\n    - 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'",
    'allow'
  ],
  [
    'script-block-list-literal',
    'build.yml',
    "build:\n  script:\n    - 'PASSWORD=\"QaLoop2026\" node app.js'",
    'block'
  ],
  [
    'script-empty-array',
    'build.yml',
    'build: {script: []}',
    'allow'
  ],
  [
    'script-flow-comment-ref',
    'build.yml',
    "build: {script: ['PASSWORD=\"$(cat /run/secrets/pw)\" node app.js', # only a comment\n \"echo public\"]}",
    'allow'
  ],
  [
    'script-flow-comment-literal',
    'build.yml',
    "build: {script: ['PASSWORD=\"QaLoop2026\" node app.js', # only a comment\n \"echo public\"]}",
    'block'
  ],
  [
    'flow-shell-keeps-sibling',
    'compose.yaml',
    "services: {app: {command: [sh, -c, 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'], environment: {PASSWORD: QaLoop2026}}}",
    'block'
  ],
  [
    'flow-script-keeps-sibling',
    'build.yml',
    "build: {script: ['PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'], PASSWORD: QaLoop2026}",
    'block'
  ],
  [
    'docker-nonshell-braced',
    'Dockerfile',
    "FROM python\nRUN <<'EOF' python\nPASSWORD='${DB_PASSWORD}'\nEOF",
    'protected'
  ],
  [
    'docker-shebang-braced',
    'Dockerfile',
    "FROM python\nRUN <<'EOF'\n#!/usr/bin/env python\nPASSWORD='${DB_PASSWORD}'\nEOF",
    'protected'
  ],
  [
    'docker-cat-heredoc-data',
    'Dockerfile',
    "FROM alpine\nRUN cat <<'EOF' >config\nPASSWORD='${DB_PASSWORD}'\nEOF",
    'protected'
  ],
  [
    'docker-copy-heredoc-data',
    'Dockerfile',
    "FROM alpine\nCOPY <<'EOF' /config\nPASSWORD='$(QaLoop2026)'\nEOF",
    'block'
  ],
  [
    'yaml-block-exact-indent',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: |2-\n        $DB_PASSWORD\n      PUBLIC: public',
    'allow'
  ],
  [
    'yaml-block-sibling-literal',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: |2-\n        $DB_PASSWORD\n      API_KEY: QaLoop2026',
    'block'
  ],
  [
    'yaml-plain-list-owner',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      - PASSWORD:\n          QaLoop2026',
    'block'
  ],
  [
    'url-underscore-value',
    'README.md',
    '//example.invalid/?token=QaLoop2026_',
    'review'
  ],
  [
    'url-bold-plus-public',
    'README.md',
    '**//example.invalid/?token=${TOKEN}** https://example.invalid',
    'allow'
  ],
  [
    'url-italic-plus-public',
    'README.md',
    '_//example.invalid/?token=${TOKEN}_ https://example.invalid',
    'allow'
  ],
  [
    'url-not-network',
    'README.md',
    'assets_//example.invalid/v3/public',
    'allow'
  ],
  [
    'compose-nested-error-ref',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD?${ERROR_MESSAGE}}',
    'allow'
  ],
  [
    'compose-required-literal-message',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD:?QaLoop2026}',
    'allow'
  ]
]
for (const row of round4) test('loop197220 round4 ' + row[0], () => policy(...row))

// Round 5: plain flow scalar ownership, malformed input and script list blocks.
const round5 = [
  [
    'flow-multiword-literal',
    'compose.yaml',
    'services: {app: {environment: {PASSWORD: QaLoop2026 suffix}}}',
    'block'
  ],
  [
    'flow-multiword-ref-suffix',
    'compose.yaml',
    'services: {app: {environment: {PASSWORD: $DB_PASSWORD suffix}}}',
    'protected'
  ],
  [
    'flow-colon-literal',
    'compose.yaml',
    'services: {app: {environment: {PASSWORD: QaLoop2026:value}}}',
    'block'
  ],
  [
    'flow-malformed-escape',
    'compose.yaml',
    'services: {app: {environment: {PASSWORD: "QaLoop2026\\q"}}}',
    'protected'
  ],
  [
    'script-list-block-ref',
    'build.yml',
    'build:\n  script:\n    - |-\n      PASSWORD="$(cat /run/secrets/pw)" node app.js',
    'allow'
  ],
  [
    'script-list-block-literal',
    'build.yml',
    'build:\n  script:\n    - |-\n      PASSWORD="QaLoop2026" node app.js',
    'block'
  ],
  [
    'script-list-block-sibling',
    'build.yml',
    'build:\n  script:\n    - |-\n      PASSWORD="$(cat /run/secrets/pw)" node app.js\n  PASSWORD: QaLoop2026',
    'block'
  ],
  [
    'script-list-two-ref',
    'build.yml',
    "build:\n  script:\n    - 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'\n    - 'mysql --password=\"$DB_PASSWORD\"'",
    'allow'
  ],
  [
    'script-list-second-literal',
    'build.yml',
    "build:\n  script:\n    - 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'\n    - 'mysql --password=\"QaLoop2026\"'",
    'block'
  ],
  [
    'compose-nested-required-suffix',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD?${ERROR_MESSAGE}}QaLoop2026',
    'protected'
  ],
  [
    'compose-nested-required-default',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD:-${FALLBACK_PASSWORD?${ERROR_MESSAGE}}}',
    'allow'
  ],
  [
    'compose-escaped-nested-required',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: $${DB_PASSWORD?${ERROR_MESSAGE}}',
    'protected'
  ]
]
for (const row of round5) test('loop197220 round5 ' + row[0], () => policy(...row))

// Round 6: independent neighbouring fields, layouts and exact existing size boundaries.
const round6 = [
  [
    'flow-quoted-key-ref',
    'compose.yaml',
    'services: {app: {environment: {"PASSWORD": "$DB_PASSWORD"}}}',
    'allow'
  ],
  [
    'flow-quoted-key-literal',
    'compose.yaml',
    'services: {app: {environment: {"PASSWORD": "QaLoop2026"}}}',
    'block'
  ],
  [
    'flow-multiline-plain-literal',
    'compose.yaml',
    'services: {app: {environment: {PASSWORD: QaLoop2026\n  suffix}}}',
    'block'
  ],
  [
    'flow-colon-public',
    'compose.yaml',
    'services: {app: {environment: {PUBLIC: https://example.invalid/public}}}',
    'allow'
  ],
  [
    'script-block-then-ref',
    'build.yml',
    "build:\n  script:\n    - |2-\n      PASSWORD=\"$(cat /run/secrets/pw)\" node app.js\n    # list comment\n    - 'mysql --password=\"$DB_PASSWORD\"'",
    'allow'
  ],
  [
    'script-block-then-literal',
    'build.yml',
    "build:\n  script:\n    - |2-\n      PASSWORD=\"$(cat /run/secrets/pw)\" node app.js\n    - 'mysql --password=\"QaLoop2026\"'",
    'block'
  ],
  [
    'script-block-neighbour-public',
    'build.yml',
    'build:\n  script:\n    - >-\n      PASSWORD="$(cat /run/secrets/pw)"\n      node app.js\n  PUBLIC: public',
    'allow'
  ],
  [
    'required-error-command-data',
    'compose.yaml',
    'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD:?curl password QaLoop2026}',
    'allow'
  ],
  [
    'docker-tabbed-shell-ref',
    'Dockerfile',
    'FROM alpine\nRUN <<-EOF /bin/bash -e\n\tPASSWORD="$(cat /run/secrets/pw)" node app.js\n\tEOF',
    'allow'
  ],
  [
    'docker-tabbed-shell-literal',
    'Dockerfile',
    'FROM alpine\nRUN <<-EOF /bin/bash -e\n\tPASSWORD="QaLoop2026" node app.js\n\tEOF',
    'block'
  ],
  [
    'docker-unclosed-data',
    'Dockerfile',
    'FROM alpine\nRUN <<EOF python\nPASSWORD="QaLoop2026"',
    'protected'
  ],
  [
    'nested-url-token-after-ref',
    'README.md',
    '_//h/?token=${TOKEN}&token=https://example.invalid/QaLoop2026_',
    'review'
  ]
]
for (const row of round6) test('loop197220 round6 ' + row[0], () => policy(...row))

for (const n of [131071, 131072, 131073]) {
  test('loop197220 bounded malformed and nested containers ' + n, () => {
    const module = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
    const code = `const { load } = require(${JSON.stringify(require.resolve('./fixtures/qa-credential-modules.cjs'))}); const { assertPublicAIFile: check } = load(${JSON.stringify(module)}); const a = require('node:assert/strict');
      for (const [path, unit] of [['compose.yaml', 'items: {\\n'], ['Dockerfile', 'RUN <<EOF\\n']]) {
        const text = unit.repeat(Math.ceil(${n}/unit.length)).slice(0,${n});
        a.equal(check(path,text), true);
      }
      const count = Math.floor(${n}/7); const ref = '$'+'{A:-';
      a.equal(check('compose.yaml', 'PASSWORD: '+ref.repeat(count)+'$'+'B'+'}'.repeat(count)), false);
      a.equal(check('compose.yaml', 'PASSWORD: '+ref.repeat(count)+'QaLoop2026'+'}'.repeat(count)), true);`
    const injection = process.env.TRONIDE_QA_MUTATION ? ['--require', require.resolve('../../../scripts/check-qa-regression-mutations.cjs')] : []
    const result = require('node:child_process').spawnSync(process.execPath, [...injection, '-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error, undefined, 'unchanged 3s budget')
    assert.equal(result.status, 0, result.stderr)
  })
}

// Round 7: the same Compose document retains its context under custom names and fences.
for (const [path, wrap] of [['custom.yml', value => value], ['README.md', value => '```yaml\n' + value + '\n```']]) {
  test('loop197220 round7 flow Compose context ' + path, async () => {
    await policy('flow-ref', path, wrap("services: {app: {environment: {PASSWORD: '$DB_PASSWORD'}}}"), 'allow')
    await policy('flow-literal', path, wrap("services: {app: {environment: {PASSWORD: 'QaLoop2026'}}}"), 'block')
  })
}

// Round 8: quoted context keys, non-Compose controls, and duplicate fields.
for (const key of ['services', '"services"', "'services'"]) {
  test('loop197220 round8 context key ' + key, async () => {
    await policy('public', 'custom.yml', key + ": {app: {environment: {PASSWORD: '$DB_PASSWORD'}}}", 'allow')
    await policy('literal', 'custom.yml', key + ": {app: {environment: {PASSWORD: 'QaLoop2026'}}}", 'block')
  })
}
test('loop197220 round8 non-Compose quoted strings remain data', async () => {
  await policy('non-compose', 'custom.yml', "settings: {PASSWORD: '$DB_PASSWORD'}", 'block')
  await policy('non-compose-fence', 'README.md', "```yaml\nsettings: {PASSWORD: '$DB_PASSWORD'}\n```", 'block')
  await policy('repeated', 'compose.yaml', "services: {app: {environment: {PASSWORD: '$DB_PASSWORD', PASSWORD: 'QaLoop2026'}}}", 'block')
})

// Round 9: explicit Docker SHELL selection is an interpreter boundary too.
const round9 = [
  [
    'docker-configured-python',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nRUN PASSWORD="${DB_PASSWORD}"',
    'protected'
  ],
  [
    'docker-configured-python-heredoc',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nRUN <<EOF\nPASSWORD="${DB_PASSWORD}"\nEOF',
    'protected'
  ],
  [
    'docker-configured-bash',
    'Dockerfile',
    'FROM node\nSHELL ["/bin/bash", "-c"]\nRUN PASSWORD="$(cat /run/secrets/pw)" node app.js',
    'allow'
  ],
  [
    'docker-explicit-bash-after-python',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nRUN <<EOF bash\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF',
    'protected'
  ],
  [
    'docker-stage-shell-reset',
    'Dockerfile',
    'FROM python AS first\nSHELL ["python", "-c"]\nFROM node\nRUN PASSWORD="$(cat /run/secrets/pw)" node app.js',
    'allow'
  ],
  [
    'docker-shebang-overrides-shell',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nRUN <<EOF\n#!/bin/bash\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF',
    'protected'
  ]
]
for (const row of round9) test('loop197220 round9 ' + row[0], () => policy(...row))

const round9Adjacent = [
  [
    'docker-inherited-stage-shell',
    'Dockerfile',
    'FROM python AS first\nSHELL ["python", "-c"]\nFROM first\nRUN PASSWORD="${DB_PASSWORD}"',
    'protected'
  ],
  [
    'docker-inherited-stage-heredoc',
    'Dockerfile',
    'FROM python AS first\nSHELL ["python", "-c"]\nFROM first\nRUN <<EOF\nPASSWORD="${DB_PASSWORD}"\nEOF',
    'protected'
  ],
  [
    'docker-heredoc-shell-test',
    'Dockerfile',
    'FROM node\nRUN <<EOF\n[ -n "$DB_PASSWORD" ]\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF',
    'allow'
  ],
  [
    'docker-heredoc-shell-test-literal',
    'Dockerfile',
    'FROM node\nRUN <<EOF\n[ -n "$DB_PASSWORD" ]\nPASSWORD="QaLoop2026" node app.js\nEOF',
    'block'
  ]
]
for (const row of round9Adjacent) test('loop197220 round9 adjacent ' + row[0], () => policy(...row))

// Round 10: heredoc data cannot mutate interpreter state; actual shebang owns execution.
const round10 = [
  [
    'copy-quoted-reference-is-data',
    'Dockerfile',
    "FROM node\nCOPY <<'EOF' /config\nPASSWORD=\"${DB_PASSWORD}\"\nEOF",
    'protected'
  ],
  [
    'copy-unquoted-reference',
    'Dockerfile',
    'FROM node\nCOPY <<EOF /config\nPASSWORD="${DB_PASSWORD}"\nEOF',
    'allow'
  ],
  [
    'copy-cannot-change-shell',
    'Dockerfile',
    "FROM python\nSHELL [\"python\", \"-c\"]\nCOPY <<'EOF' /config\nSHELL [\"bash\", \"-c\"]\nEOF\nRUN PASSWORD=\"${DB_PASSWORD}\"",
    'protected'
  ],
  [
    'copy-cannot-execute-run',
    'Dockerfile',
    "FROM node\nCOPY <<'EOF' /config\nRUN PASSWORD=\"$(QaLoop2026)\"\nEOF",
    'block'
  ],
  [
    'docker-python-shebang-mentions-bash',
    'Dockerfile',
    'FROM python\nRUN <<EOF\n#!/usr/bin/env python bash\nPASSWORD="${DB_PASSWORD}"\nEOF',
    'protected'
  ],
  [
    'docker-numeric-stage-shell',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nFROM 0\nRUN PASSWORD="${DB_PASSWORD}"',
    'protected'
  ],
  [
    'docker-shell-overrides-back',
    'Dockerfile',
    'FROM node\nSHELL ["python", "-c"]\nSHELL ["/bin/bash", "-o", "pipefail", "-c"]\nRUN PASSWORD="$(cat /run/secrets/pw)" node app.js',
    'allow'
  ],
  [
    'docker-configured-python-cmd',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nCMD PASSWORD="${DB_PASSWORD}"',
    'protected'
  ],
  [
    'docker-shell-fixed-script',
    'Dockerfile',
    'FROM node\nSHELL ["bash", "-c", "echo"]\nRUN PASSWORD="${DB_PASSWORD}"',
    'protected'
  ],
  [
    'docker-malformed-shell',
    'Dockerfile',
    'FROM node\nSHELL ["bash"\nRUN PASSWORD="${DB_PASSWORD}"',
    'protected'
  ]
]
for (const row of round10) test('loop197220 round10 ' + row[0], () => policy(...row))

// Round 11: stage isolation, COPY boundaries, shell opt-in, and line-ending controls.
const round11 = [
  [
    'docker-exec-overrides-configured-shell',
    'Dockerfile',
    'FROM python\nSHELL ["python", "-c"]\nRUN ["bash", "-c", "PASSWORD=\\"$(cat /run/secrets/pw)\\" node app.js"]',
    'allow'
  ],
  [
    'docker-stage-shell-copy-not-alias',
    'Dockerfile',
    'FROM python AS first\nSHELL ["python", "-c"]\nFROM first AS second\nSHELL ["bash", "-c"]\nFROM first\nRUN PASSWORD="${DB_PASSWORD}"',
    'protected'
  ],
  [
    'copy-does-not-reset-shell',
    'Dockerfile',
    "FROM python\nSHELL [\"python\", \"-c\"]\nCOPY <<'EOF' /file\nFROM node\nEOF\nRUN PASSWORD=\"${DB_PASSWORD}\"",
    'protected'
  ],
  [
    'copy-sibling-literal',
    'Dockerfile',
    'FROM node\nCOPY <<EOF /file\nPASSWORD="${DB_PASSWORD}"\nEOF\nENV PASSWORD="QaLoop2026"',
    'block'
  ],
  [
    'copy-data-literal',
    'Dockerfile',
    "FROM node\nCOPY <<'EOF' /file\nPASSWORD=\"QaLoop2026\"\nEOF",
    'block'
  ],
  [
    'copy-unclosed-protected',
    'Dockerfile',
    "FROM node\nCOPY <<'EOF' /file\nPASSWORD=\"${DB_PASSWORD}\"",
    'protected'
  ],
  [
    'copy-multiple-protected',
    'Dockerfile',
    'FROM node\nCOPY <<A <<B /\npublic\nA\nPASSWORD="${DB_PASSWORD}"\nB',
    'protected'
  ],
  [
    'docker-env-shebang-shell',
    'Dockerfile',
    'FROM node\nRUN <<EOF\n#!/usr/bin/env -S bash -e\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF',
    'allow'
  ],
  [
    'docker-delayed-shebang-comment',
    'Dockerfile',
    'FROM node\nRUN <<EOF\n\n#!/usr/bin/env python\nPASSWORD="$DB_PASSWORD" node app.js\nEOF',
    'allow'
  ],
  [
    'docker-crlf-ref',
    'Dockerfile',
    'FROM node\r\nRUN <<EOF bash\r\nPASSWORD="$(cat /run/secrets/pw)" node app.js\r\nEOF',
    'allow'
  ]
]
for (const row of round11) test('loop197220 round11 ' + row[0], () => policy(...row))
