/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
// TRONIDE-197 (Jira 89157) / TRONIDE-220 (Jira 89158): the forms QA returned on
// 2026-11-12, each with its 0879b873 policy, plus the reference/literal
// counterpart that must keep its 771d7b71 policy.
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral, hasAmbiguousCredentialExpression } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const M = 'QaReturnNov12x'; const AIZA = 'AIzaSyQaReturnNov12abcdefghijklmnop0'
const compose = c => 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n' + c
const pod = c => 'apiVersion: v1\nkind: Pod\nspec:\n  containers:\n    - name: app\n      image: example.invalid/not-pulled:fixture\n' + c
const circle = s => 'version: 2.1\njobs:\n  build:\n    docker:\n      - image: cimg/node:20.0\n    steps:\n      - checkout\n' + s
const cases = [
  // 89157 / TRONIDE-197: parameters after an unencoded nested URL belong to the outer URL.
  ['197-nested-oauth-literal', 'oauth.js', "const url = 'https://graph.facebook.com/v19.0/oauth/access_token?client_id=123&redirect_uri=https://app.example/cb&client_secret=" + M + "&code=abc'", 'review'],
  ['197-nested-oauth-reference', 'oauth.js', "const url = 'https://graph.facebook.com/v19.0/oauth/access_token?client_id=123&redirect_uri=https://app.example/cb&client_secret={{client_secret}}&code=abc'", 'allow'],
  ['197-nested-query-literal', 'README.md', 'https://proxy.example/fetch?url=https://cdn.example/a.json&apikey=' + M, 'review'],
  ['197-nested-query-reference', 'README.md', 'https://proxy.example/fetch?url=https://cdn.example/a.json&apikey=$API_KEY', 'allow'],
  ['197-nested-fragment-literal', 'README.md', 'https://app.example/#redirect=https://a.example/&access_token=' + M, 'review'],
  ['197-nested-fragment-reference', 'README.md', 'https://app.example/#redirect=https://a.example/&access_token={{access_token}}', 'allow'],
  ['197-nested-key-literal', 'README.md', 'https://app.example/?redirect=https://a.example/&key=' + AIZA, 'review'],
  ['197-nested-key-public', 'README.md', 'https://app.example/?redirect=https://a.example/&key=value', 'allow'],
  ['197-nested-chain-literal', 'README.md', 'https://a.example/?a=https://b.example/&b=https://c.example/&client_secret=' + M, 'review'],
  ['197-nested-public', 'README.md', 'https://accounts.example/auth?client_id=abc&redirect_uri=https://app.example/callback&response_type=code&state=xyz', 'allow'],
  // 89158 / TRONIDE-220 group A: 0879 review/exclude.
  ['220-heredoc-login-literal', 'Dockerfile', 'FROM alpine\nRUN docker login -u ci -p ' + M + ' registry && cat <<EOF\nhello\nEOF', 'review'],
  ['220-heredoc-login-reference', 'Dockerfile', 'FROM alpine\nRUN docker login -u ci -p "$CI_PASSWORD" registry && cat <<EOF\nhello\nEOF', 'allow'],
  ['220-heredoc-mysql-literal', 'Dockerfile', 'FROM mysql\nRUN mysql -u root -p' + M + ' app <<EOF\nSELECT 1;\nEOF', 'review'],
  ['220-heredoc-mysql-reference', 'Dockerfile', 'FROM mysql\nRUN mysql -u root -p"$MYSQL_ROOT_PASSWORD" app <<EOF\nSELECT 1;\nEOF', 'allow'],
  ['220-heredoc-env-literal', 'Dockerfile', 'FROM node\nRUN API_KEY=' + M + ' node <<EOF\nconsole.log(1)\nEOF', 'review'],
  ['220-heredoc-env-reference', 'Dockerfile', 'FROM node\nRUN API_KEY=$API_KEY node <<EOF\nconsole.log(1)\nEOF', 'allow'],
  ['220-compose-command-curl-literal', 'docker-compose.yml', compose('    command:\n      - curl -u deploy:' + M + ' https://h.example'), 'review'],
  ['220-compose-command-curl-reference', 'docker-compose.yml', compose('    command:\n      - curl -u "deploy:$DEPLOY_PASSWORD" https://h.example'), 'allow'],
  ['220-compose-entrypoint-env-literal', 'docker-compose.yml', compose('    entrypoint:\n      - API_KEY=' + M + ' node app.js'), 'block'],
  ['220-compose-entrypoint-env-reference', 'docker-compose.yml', compose('    entrypoint:\n      - API_KEY=$API_KEY node app.js'), 'allow'],
  ['220-k8s-command-curl-literal', 'k8s/pod.yaml', pod('      command:\n        - curl -u deploy:' + M + ' https://h.example'), 'review'],
  ['220-k8s-command-env-literal', 'k8s/pod.yaml', pod('      command:\n        - API_KEY=' + M + ' node app.js'), 'block'],
  ['220-k8s-command-argv-public', 'k8s/pod.yaml', pod('      command:\n        - node\n        - app.js\n        - --port\n        - "3000"'), 'allow'],
  ['220-markdown-flow-plain-literal', 'README.md', '```yaml\npassword: [' + M + ']\n```', 'review'],
  ['220-markdown-flow-quoted-literal', 'README.md', '```yaml\napi_key: ["' + M + '"]\n```', 'review'],
  ['220-markdown-flow-reference', 'README.md', '```yaml\npassword: ["$PASSWORD"]\napi_key: [${API_KEY}]\n```', 'allow'],
  // 89158 / TRONIDE-220 group B: 0879 exportable references.
  ['220-docker-ash-reference', 'Dockerfile', 'FROM alpine\nSHELL ["/bin/ash","-eo","pipefail","-c"]\nRUN mysql -u root -p"$DB_PASSWORD"', 'allow'],
  ['220-docker-ash-literal', 'Dockerfile', 'FROM alpine\nSHELL ["/bin/ash","-eo","pipefail","-c"]\nRUN mysql -u root -p' + M, 'review'],
  ['220-k8s-dependent-env-reference', 'k8s/pod.yaml', pod('      command: ["mysqld","--password=$(DB_PASSWORD)"]'), 'allow'],
  ['220-k8s-dependent-env-literal', 'k8s/pod.yaml', pod('      command: ["mysqld","--password=' + M + '"]'), 'block'],
  ['220-helm-values-reference', 'chart/templates/deployment.yaml', pod('      command: ["app", "--api-key={{ .Values.apiKey }}"]'), 'allow'],
  ['220-helm-values-list-reference', 'chart/templates/deployment.yaml', pod('      command:\n        - app\n        - --api-key={{ .Values.apiKey }}'), 'allow'],
  ['220-helm-values-literal', 'chart/templates/deployment.yaml', pod('      command: ["app", "--api-key=' + M + '"]'), 'block'],
  ['220-gitlab-before-script-reference', '.gitlab-ci.yml', 'test:\n  before_script:\n    - export API_KEY="$API_KEY"\n    - mysql --password="$DB_PASSWORD"\n  script:\n    - npm test', 'allow'],
  ['220-gitlab-before-script-literal', '.gitlab-ci.yml', 'test:\n  before_script:\n    - mysql --password=' + M + '\n  script:\n    - npm test', 'protected'],
  ['220-travis-before-install-reference', '.travis.yml', 'language: node_js\nbefore_install:\n  - export API_KEY="$API_KEY"\n  - mysql --password="$DB_PASSWORD"\nscript:\n  - npm test', 'allow'],
  ['220-gitlab-docker-login-reference', '.gitlab-ci.yml', 'build:\n  before_script:\n    - docker login -u "$CI_REGISTRY_USER" -p "$CI_REGISTRY_PASSWORD" "$CI_REGISTRY"\n  script:\n    - docker build .', 'allow'],
  ['220-gitlab-docker-login-literal', '.gitlab-ci.yml', 'build:\n  before_script:\n    - docker login -u ci -p ' + M + ' registry.example\n  script:\n    - docker build .', 'review'],
  ['220-circleci-run-command-reference', '.circleci/config.yml', circle('      - run:\n          name: Login\n          command: docker login -u "$DOCKER_USER" -p "$DOCKER_PASS"'), 'allow'],
  ['220-circleci-run-command-literal', '.circleci/config.yml', circle('      - run:\n          name: Login\n          command: docker login -u ci -p ' + M + ' registry.example'), 'review'],
  ['220-circleci-run-block-literal', '.circleci/config.yml', circle('      - run:\n          name: Deploy\n          command: |\n            echo start\n            curl -u deploy:' + M + ' https://h.example'), 'review'],
  ['220-circleci-run-block-reference', '.circleci/config.yml', circle('      - run:\n          name: Deploy\n          command: |\n            echo start\n            curl -u "deploy:$DEPLOY_PASSWORD" https://h.example'), 'allow']
]
async function policy (id, path, content, expected) {
  const literal = hasCredentialLiteral(content, { sourcePath: path, includeBareHex: false })
  const state = literal ? 'block' : hasAmbiguousCredentialExpression(content, { sourcePath: path }) ? 'review' : 'allow'
  if (expected === 'protected') assert.notEqual(state, 'allow', id)
  else assert.equal(state, expected, id)
  if (state === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, content), state === 'review', id)
  const files = { [path]: content, 'public.txt': 'public control' }
  const result = await exportWorkspaceSource.call({ _workspaceBundleName: () => 'qa-nov12', _captureWorkspaceMutationContext: () => ({ workspace: 'qa-nov12', generation: 1 }), _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }), openedFiles: {}, currentFile: () => path })
  assert.deepEqual({ ...result.files }, state === 'block' ? { 'public.txt': 'public control' } : files)
  assert.deepEqual(result.warnings.map(w => w.path), state === 'block' ? [path] : [])
  assert.deepEqual(result.safetyWarnings.map(w => w.path), state === 'review' ? [path] : [])
  assert.ok(!JSON.stringify([...result.warnings, ...result.safetyWarnings]).includes(M))
}
for (const [id, path, content, expected] of cases) test('returned-nov12 ' + id, () => policy(id, path, content, expected))

// The repaired paths stay linear on adversarial 128 KiB inputs (unchanged 3s budget).
const shapes = [
  ['README.md', 'https://a.example/?r=', 'https://b.example/&r=', ''],
  ['README.md', 'https://a.example/?r=https://b.example/', '&a=1', ''],
  ['Dockerfile', 'FROM node\nRUN ', '$(a ', '<<EOF\nhi\nEOF\n'],
  ['docker-compose.yml', 'services:\n  app:\n    command:\n      - ', 'a ', '\n'],
  ['.circleci/config.yml', 'jobs:\n  b:\n    steps:\n', '      - run:\n          name: x\n          command: curl -u "$U:$P" h\n', ''],
  ['README.md', '```yaml\npassword: [', 'a,', 'b]\n```\n']
]
for (const [index, [path, head, unit, tail]] of shapes.entries()) {
  test('returned-nov12 repaired path stays within the 3s budget: ' + index + ' ' + path, () => {
    const n = 131072
    const module = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
    const code = `const { load } = require(${JSON.stringify(require.resolve('./fixtures/qa-credential-modules.cjs'))}); const { assertPublicAIFile: check } = load(${JSON.stringify(module)});
      const [path, head, unit, tail] = ${JSON.stringify([path, head, unit, tail])}; check(path, head + unit.repeat(Math.ceil(${n} / unit.length)).slice(0, ${n}) + tail)`
    const injection = process.env.TRONIDE_QA_MUTATION ? ['--require', require.resolve('../../../scripts/check-qa-regression-mutations.cjs')] : []
    const result = require('node:child_process').spawnSync(process.execPath, [...injection, '-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error, undefined, 'unchanged 3s budget')
    assert.equal(result.status, 0, result.stderr)
  })
}
