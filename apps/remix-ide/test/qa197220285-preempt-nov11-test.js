/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
// Paired regressions for 197/220/285 boundaries that ca2a9dc33 changed relative
// to b025f4208/3d711d22b: each literal case has a public counterpart.
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { hasCredentialLiteral: literal, hasAmbiguousCredentialExpression: ambiguous } = load('libs/remix-code-reader/src/services/credential-content.js')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const state = (text, sourcePath) => literal(text, { sourcePath, includeBareHex: false }) ? 'block' : ambiguous(text, { sourcePath }) ? 'review' : 'allow'
const marker = 'QaPreemptLiteral2026'
const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const exportOne = (path, content) => exportWorkspaceSource.call({
  _workspaceBundleName: () => 'qa-preempt',
  _captureWorkspaceMutationContext: () => ({ workspace: 'qa-preempt', generation: 1 }),
  _collectWorkspaceBundleFiles: async () => ({ files: { [path]: content }, skipped: [] }),
  openedFiles: {},
  currentFile: () => path
})
const wraps = [
  ['run.sh', s => s],
  ['README.md', s => '```bash\n' + s + '\n```'],
  ['workflow.yml', s => 'steps:\n  - run: ' + s],
  ['package.json', s => JSON.stringify({ scripts: { deploy: s } })],
  ['Dockerfile', s => 'FROM node\nRUN ' + s]
]
const pair = (title, literals, publics, paths = wraps) => {
  for (const [path, wrap] of paths) {
    test(title + ' ' + path, () => {
      for (const source of literals) assert.notEqual(state(wrap(source), path), 'allow', 'literal: ' + source)
      for (const source of publics) assert.equal(state(wrap(source), path), 'allow', 'public: ' + source)
    })
  }
}

// --- 220: Dockerfile instructions are not executables -----------------------
test('preempt220 Dockerfile instructions introduce shell commands', () => {
  for (const instruction of ['RUN', 'CMD', 'ENTRYPOINT', 'ONBUILD RUN', 'HEALTHCHECK CMD', 'HEALTHCHECK --interval=30s --timeout=3s CMD', 'run']) {
    assert.equal(state(`FROM node\n${instruction} curl -u qa:${marker} https://h`, 'Dockerfile'), 'review', instruction)
    assert.equal(state(`FROM node\n${instruction} curl -u "$U:$P" https://h`, 'Dockerfile'), 'allow', instruction)
  }
  assert.equal(state(`FROM node\nRUN API_KEY=${marker} ./run`, 'Dockerfile'), 'review')
  // Decided only by the instruction view: assignment heads and echo output.
  assert.equal(state(`FROM node\nRUN TOKEN=$(echo ${marker}) ./x`, 'Dockerfile'), 'review')
  assert.equal(state(`FROM node\nRUN echo ${marker} | docker login -u qa --password-stdin`, 'Dockerfile'), 'review')
  assert.equal(state('FROM node\nRUN TOKEN=$(gh auth token) ./x', 'Dockerfile'), 'allow')
  assert.equal(state(`FROM node\nRUN docker login -u qa -p ${marker}`, 'Dockerfile.prod'), 'review')
  assert.equal(state(`FROM node\nRUN mysqldump -u root -p${marker} db`, 'Dockerfile'), 'review')
})
test('preempt220 Dockerfile references are not blocked credentials', async () => {
  for (const source of [
    'RUN PASSWORD="$PASSWORD" ./run', 'RUN export API_KEY="$API_KEY"', 'ARG PASSWORD\nRUN PASSWORD="$PASSWORD" ./setup',
    'RUN --mount=type=secret,id=pw PASSWORD="$(cat /run/secrets/pw)" ./run', 'RUN set -e && PASSWORD="$(cat /pw)" ./run',
    'RUN npm ci\nCMD ["node", "server.js"]', 'HEALTHCHECK --interval=30s CMD curl -f http://localhost/ || exit 1',
    'ARG NPM_TOKEN\nRUN echo "//registry.npmjs.org/:_authToken=${NPM_TOKEN}" > .npmrc && npm ci'
  ]) {
    const content = 'FROM node\n' + source
    assert.equal(state(content, 'Dockerfile'), 'allow', source)
    assert.equal(assertPublicAIFile('Dockerfile', content), false, source)
    const result = await exportOne('Dockerfile', content)
    assert.equal(result.files.Dockerfile, content)
    assert.equal(result.safetyWarnings.length, 0, source)
  }
})
test('preempt220 Dockerfile exec form arrays pass literal arguments without a shell', () => {
  for (const instruction of ['RUN', 'CMD', 'ENTRYPOINT', 'HEALTHCHECK CMD']) {
    assert.equal(state(`FROM node\n${instruction} ["curl","-u","qa:${marker}","https://h"]`, 'Dockerfile'), 'block', instruction)
    // Docker exec form does not expand environment variables either. A real
    // external reference requires an explicit shell, covered separately.
    assert.equal(state(`FROM node\n${instruction} ["curl", "-u", "$U:$P", "https://h"]`, 'Dockerfile'), 'block', instruction)
  }
  assert.equal(state('FROM node\nRUN ["sh", "-c", "echo \\"ok\\""]', 'Dockerfile'), 'allow')
})

// --- 220: NAME=value arguments and option values ------------------------------
pair('preempt220 argument assignments retain credential values', [
  `docker run -e API_KEY=${marker} img`, `docker run -it -e PASSWORD=${marker} img`, `docker run --env SECRET_KEY=${marker} img`,
  `docker compose run -e API_KEY=${marker} app`, `docker run -e "PASSWORD=${marker}" img`, `./deploy API_KEY=${marker}`,
  `heroku config:set API_KEY=${marker}`, `make deploy PASSWORD=${marker}`, `echo API_KEY=${marker} > .env`,
  `kubectl create secret generic s --from-literal=password=${marker}`, `helm install x ./chart --set postgresql.auth.password=${marker}`,
  `npm run deploy -- --api-key=${marker}`, `npm run deploy -- --private-key ${marker}`, "docker run -e 'PASSWORD=$PASSWORD' img",
  `sh -c "PASSWORD=${marker} npm start"`
], [
  'sh -c "PASSWORD=$P npm start"', 'bash -c "API_KEY= npm start"', 'docker run -e "PASSWORD= x" img',
  'docker run -e API_KEY=$API_KEY img', 'docker run -e "PASSWORD=${PASSWORD}" img', 'docker run -e NODE_ENV=production img',
  'make deploy PASSWORD=$PASSWORD', 'helm install x ./chart --set auth.password=$PW', 'helm install x ./chart --set image.tag=1.0',
  'kubectl create secret generic s --from-literal=username=admin', "printf 'API_KEY=%s\\n' \"$KEY\" > .env",
  'docker build --build-arg API_KEY=$API_KEY .', 'npm run build -- --mode production', 'git push -u origin main'
])

// --- 220: case patterns, command runners, stdin credentials -------------------
pair('preempt220 case pattern commands', [
  `case "$1" in deploy) curl -u qa:${marker} https://h ;; esac`, `case "$1" in a|b) docker login -u qa -p ${marker} ;; esac`,
  `case "$1" in deploy) TOKEN=$(echo ${marker}) ./x ;; esac`, `case "$1" in deploy) echo ${marker} | docker login --password-stdin ;; esac`
], ['case "$1" in deploy) curl -u "$U:$P" https://h ;; esac', 'case "$1" in start) npm start ;; stop) npm stop ;; esac'])
pair('preempt220 wrapper grammar', [
  `env TOKEN=$(echo ${marker}) ./x`, `time echo ${marker} | docker login -u qa --password-stdin`,
  `sudo -u docker docker login -u qa -p ${marker}`, `nice -n 5 docker login -u qa -p ${marker}`
], ['env TOKEN=$(gh auth token) ./x', 'sudo -u docker docker login -u qa --password-stdin', 'sudo -u postgres psql'])
pair('preempt220 command runners pass credentials through', [
  `watch -n 5 curl -u qa:${marker} https://h`, `proxychains curl -u qa:${marker} https://h`, `ssh host curl -u qa:${marker} https://h`,
  `doas curl -u qa:${marker} https://h`, `strace -f curl -u qa:${marker} https://h`, `\\curl -u qa:${marker} https://h`,
  `curl.exe -u qa:${marker} https://h`, `kubectl exec -it pod -- docker login -u qa -p ${marker}`
], [
  'watch -n 5 curl -u "$U:$P" https://h', 'doas -u admin curl -u "$U:$P" https://h', 'apt-get install -y curl mysql-client',
  'brew install mysql && mysql -u root -p', 'ssh host uptime', 'watch -n 5 kubectl get pods'
])
pair('preempt220 literal stdin credentials', [
  `echo ${marker} | docker login -u qa --password-stdin`, `printf %s ${marker} | podman login -u qa --password-stdin`,
  `gh auth login --with-token <<< ${marker}`, `curl -K- <<< "user = qa:${marker}"`
], [
  'echo $CR_PAT | docker login ghcr.io -u USERNAME --password-stdin', 'echo "$TOKEN" | gh auth login --with-token',
  'cat ~/pw.txt | docker login --username foo --password-stdin', 'gh auth login --with-token < token.txt',
  'echo ok || docker login -u qa --password-stdin', 'curl -K ~/.curlrc https://h'
])

// --- 220: shell TOKEN output and empty references -----------------------------
pair('preempt220 shell TOKEN with a literal suffix', [`TOKEN=$(printf ${marker})-end`], ['PUBLIC=$(printf documentation)-end'])
pair('preempt220 service TOKEN with a literal suffix', [`BOT_TOKEN=$(printf ${marker})-end`], ['APP_LABEL=$(printf documentation)-end'])
pair('preempt220 shell TOKEN literal output', [`TOKEN=$(echo ${marker}) ./x`, `TOKEN=$(printf ${marker})`, `export TOKEN="$(echo ${marker})"`], [
  'TOKEN=$(gh auth token) ./x', 'TOKEN=$(cat .token)', 'PUBLIC=$(echo documentation) ./x', 'VERSION=$(echo "$TAG" | sed s/v//)'
])
// --- QA 2026-11-11: curl key as user name, service tokens, 286 boundaries ---
pair('preempt220 curl key passed as user name', [
  `curl -u sk_live_${marker}: https://api.stripe.com`, `curl --user=${marker}: https://h`, `curl --user ${marker}: https://h`,
  `curl -u "${marker}:" https://h`, `curl -usk_test_${marker}: https://h`, 'curl -u ghp_abc: https://h'
], ['curl -u qa: https://h', 'curl -u deploy: https://h', 'curl -u "$STRIPE_KEY:" https://h', 'curl -u "${KEY}:" https://h', 'curl -u qa https://h', 'curl -u : --negotiate https://h'])
pair('preempt220 service TOKEN literal output', [`GITHUB_TOKEN=$(echo ${marker})`, `export NPM_TOKEN="$(printf ${marker})"`, `BOT_TOKEN=\`echo ${marker}\` ./bot`],
  ['GITHUB_TOKEN=$(gh auth token)', 'NPM_TOKEN=$(cat ~/.npm-token)', 'TOKEN_FILE=$(echo token.txt)'])
test('preempt220 Make service TOKEN owners', () => {
  assert.equal(state(`GITHUB_TOKEN := $(shell printf ${marker})-end`, 'Makefile'), 'review')
  assert.equal(state('PUBLIC := $(shell printf documentation)-end', 'Makefile'), 'allow')
  for (const source of [`GITHUB_TOKEN := $(shell printf ${marker})`, `deploy:\n\tGITHUB_TOKEN=$$(echo ${marker}) ./x`, `NPM_TOKEN ?= ${marker}`, `TOKEN := ${marker}`, `deploy:\n\tTOKEN=${marker} ./x`]) {
    assert.notEqual(state(source, 'Makefile'), 'allow', source)
  }
  for (const source of ['GITHUB_TOKEN := $(shell gh auth token)', 'GITHUB_TOKEN ?= $(GITHUB_TOKEN)', 'TOKEN_FILE := .token', 'deploy:\n\tPUBLIC=$$(echo documentation) ./x', 'NPM_TOKEN ?=']) {
    assert.equal(state(source, 'Makefile'), 'allow', source)
  }
})
pair('preempt286 attached or mis-spaced values are not empty assignments', [
  `PASSWORD=(${marker})`, `API_KEY=("${marker}")`, `PRIVATE_KEY={${marker}}`, `PASSWORD=<<<${marker}`, `PASSWORD= "${marker}"`,
  `PASSWORD= $(echo ${marker})`, `PASSWORD= '${marker}'`, `PASSWORD= \`echo ${marker}\``
], [
  'PASSWORD= npm start', 'PASSWORD="" npm start', "PASSWORD='' npm start", 'API_KEY= node app.js', 'SECRET= node a.js', 'PASSWORD= "$PW" ./x',
  'PASSWORD= # empty\nnpm start', 'export PASSWORD=; npm start', '(PASSWORD=)', 'PASSWORD= ./run.sh', 'PASSWORD='
], [['run.sh', s => s], ['README.md', s => '```bash\n' + s + '\n```']])
test('preempt220 empty defaults and unset errors are references', () => {
  for (const [path, source] of [
    ['Makefile', 'deploy:\n\tTOKEN=${TOKEN:-} ./x'], ['Makefile', 'deploy:\n\tTOKEN=$${TOKEN:-} ./x'], ['run.sh', 'export TOKEN=${TOKEN:-}'],
    ['run.sh', 'API_KEY=${API_KEY:?API_KEY is required} ./run'], ['run.sh', 'PASSWORD=${PASSWORD-} ./run'], ['run.sh', 'PASSWORD=${PASSWORD:=} ./run']
  ]) assert.equal(state(source, path), 'allow', source)
  for (const [path, source] of [
    ['Makefile', 'deploy:\n\tTOKEN=$${TOKEN:-' + marker + '} ./x'], ['run.sh', 'PASSWORD=${PASSWORD:-' + marker + '} ./run'],
    ['run.sh', 'PASSWORD=${PASSWORD:+' + marker + '} ./run'], ['run.sh', 'PASSWORD=${PASSWORD:?$(echo ' + marker + ')} ./run']
  ]) assert.notEqual(state(source, path), 'allow', source)
})

// --- 220: YAML/TOML documentation fences -------------------------------------
test('preempt220 YAML documentation fence values have an owner', async () => {
  for (const source of [
    '```yaml\npassword: ' + marker + '\n```', '```yml\napi_key: ' + marker + '\n```', '```yaml\ndb:\n  password: ' + marker + '\n```',
    '```yaml\nsecret: ' + marker + ' # prod\n```', '```yaml\n- access_token: ' + marker + '\n```'
  ]) {
    assert.notEqual(state(source, 'README.md'), 'allow', source)
    assert.equal(assertPublicAIFile('README.md', source), true, source)
    const result = await exportOne('README.md', source)
    assert.equal(result.files['README.md'], source)
    assert.equal(result.safetyWarnings.length, 1, source)
  }
  for (const source of [
    '```yaml\npassword: ${DB_PASSWORD}\nuser: app\n```', '```yaml\nauth:\n  password: <your-password>\n```', '```yaml\npassword: null\napi_key: ~\n```',
    '```yaml\nrequire_password: true\npassword: false\n```', '```yaml\npassword: |\n  ${DB_PASSWORD}\n```', '```yaml\npassword: !vault |\n  $ANSIBLE_VAULT\n```',
    '```yaml\npassword: YOUR_PASSWORD\n```', '```yaml\nname: app\nport: 8080\n```', '```toml\npassword = ""\n```'
  ]) assert.equal(state(source, 'README.md'), 'allow', source)
  // A block scalar is a value, not a blanket public-documentation exemption.
  // "see vault" is literal password data; only an actual external reference
  // represents the public-reference counterpart above.
  assert.equal(state('```yaml\npassword: |\n  see vault\n```', 'README.md'), 'block')
})

// --- 197: username-only URLs --------------------------------------------------
test('preempt197 username-only URLs are public outside HTTP userinfo', () => {
  for (const scheme of ['amqp', 'amqps', 'sftp', 'git', 'ftp', 'svn+ssh', 'postgresql+psycopg2', 'postgresql+asyncpg', 'mysql+pymysql', 'mongodb+srv', 'ssh', '1.ssh', '-git+ssh']) {
    assert.equal(assertPublicAIFile('README.md', `${scheme}://deploy@host.example:1234/app`), false, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://deploy:@host.example/app`), false, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://deploy:${marker}@host.example/app`), true, scheme)
  }
  assert.equal(assertPublicAIFile('README.md', 'jdbc:postgresql://app@db:5432/app'), false)
  for (const scheme of ['https', 'http', 'wss', 'ws', 'git+https', '1.https']) assert.equal(assertPublicAIFile('README.md', `${scheme}://${marker}@host.example/`), true, scheme)
})
test('preempt197 Redis lone userinfo is a password', async () => {
  // Lettuce/Spring Boot and redis-py read redis://secret@host as the password.
  for (const scheme of ['redis', 'rediss', 'redis+sentinel', 'redis-sentinel', 'rediss-sentinel', 'valkey', 'valkeys', '1.redis']) {
    assert.equal(assertPublicAIFile('README.md', `${scheme}://${marker}@cache:6379`), true, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://:${marker}@cache:6379`), true, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://default:${marker}@cache:6379`), true, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://default:@cache:6379/0`), false, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://\${REDIS_PASSWORD}@cache:6379`), false, scheme)
    assert.equal(assertPublicAIFile('README.md', `${scheme}://cache:6379/0`), false, scheme)
  }
  const yml = `spring:\n  data:\n    redis:\n      url: redis://${marker}@cache:6379`
  assert.equal(assertPublicAIFile('application.yml', yml), true)
  const result = await exportOne('application.yml', yml)
  assert.equal(result.files['application.yml'], yml)
  assert.equal(result.safetyWarnings.length, 1)
})

// --- 285: provider path slots -------------------------------------------------
test('preempt285 provider path templates and placeholders are not keys', () => {
  const templates = ['{}', '{0}', '{key}', '{settings.INFURA_KEY}', '{{INFURA_KEY}}', '{{ infura_key }}', '%INFURA_KEY%', '%s', '%v', '%d', ':projectId', '$(INFURA_KEY)',
    'PROJECT_ID', 'INFURA_API_KEY', 'YOUR_API_KEY', 'YOUR-PROJECT-ID', 'your-api-key', 'your_infura_key', 'demo', 'xxx', 'xxxxxxxx', '...', '<key>', '[INFURA_KEY]']
  for (const key of templates) {
    for (const url of [`https://mainnet.infura.io/v3/${key}`, `wss://mainnet.infura.io/ws/v3/${key}`, `https://eth-mainnet.g.alchemy.com/v2/${key}`, `https://x.quiknode.pro/${key}/`]) {
      assert.equal(assertPublicAIFile('README.md', url), false, url)
    }
  }
  for (const source of [
    "url = f\"https://mainnet.infura.io/v3/{os.environ['INFURA_KEY']}\"", "url = f\"https://mainnet.infura.io/v3/{os.getenv('INFURA_KEY')}\"",
    'url = "https://mainnet.infura.io/v3/{}".format(key)', 'let url = format!("https://mainnet.infura.io/v3/{}", key);',
    'url := fmt.Sprintf("https://mainnet.infura.io/v3/%v", key)', 'const url = `https://mainnet.infura.io/v3/${process.env["INFURA_KEY"]}`'
  ]) assert.equal(assertPublicAIFile('deploy.py', source), false, source)
})
test('preempt285 provider keys still require confirmation', () => {
  for (const url of [
    `https://mainnet.infura.io/v3/${hex}`, `wss://mainnet.infura.io/ws/v3/${hex}`, `https://gas.api.infura.io/v3/${hex}`, `https://mainnet.infura.io/v3/${marker}`,
    `https://eth-mainnet.g.alchemy.com/v2/${marker}`, `https://eth-mainnet.g.alchemy.com/nft/v2/${marker}/getNFTs`, `https://eth-mainnet.alchemyapi.io/v2/${marker}`,
    `https://x.quiknode.pro/${hex}/`, `https://api.telegram.org/bot123456:${marker}/getMe`, `https://hooks.slack.com/services/T000/B000/${marker}`,
    `(see https://mainnet.infura.io/v3/${hex}).`, `[rpc](https://mainnet.infura.io/v3/${hex})`
  ]) assert.equal(assertPublicAIFile('README.md', url), true, url)
})

// --- 197/285: prose punctuation around URLs ----------------------------------
test('preempt197 prose punctuation after a URL is not part of its value', () => {
  const references = ['https://h.example/?token=$TOKEN', 'https://h.example/?token=${TOKEN}', 'https://h.example/?token=${{ secrets.TOKEN }}',
    'https://mainnet.infura.io/v3/${INFURA_KEY}', 'https://mainnet.infura.io/v3/YOUR_API_KEY', 'https://mainnet.infura.io/v3/']
  for (const url of references) {
    for (const prose of [`(see ${url})`, `See ${url}.`, `${url}, then`, `${url};`, `{url: ${url}}`, `请参考 ${url}。`, `（见 ${url}）`, `[${url}]`, `(${url}).`, `${url}!`]) {
      assert.equal(assertPublicAIFile('README.md', prose), false, prose)
    }
  }
  // Prose "access_token=$T;" is a separate documentation-assignment rule.
  for (const prose of ['(see https://h.example/#access_token=$T)', 'See https://h.example/#access_token=$T.']) assert.equal(assertPublicAIFile('README.md', prose), false, prose)
  for (const prose of [`(see https://h.example/?token=${marker}).`, `See https://h.example/#access_token=${marker}.`, `{url: https://h.example/?token=${marker}}`,
    `https://en.example.org/wiki/A_(b)?token=${marker}`, `See https://h.example/(a)/?token=${marker})`]) {
    assert.equal(assertPublicAIFile('README.md', prose), true, prose)
  }
})
test('preempt197 query template slots are references', () => {
  for (const slot of ['{{token}}', '{{ token }}', '%TOKEN%', ':token', '$(TOKEN)', '{0}', '{}', '%v', '{token}', '{settings.token}']) {
    assert.equal(assertPublicAIFile('README.md', `https://h.example/?token=${slot}`), false, slot)
    assert.equal(assertPublicAIFile('README.md', `https://h.example/?token=${slot}-${marker}`), true, slot)
  }
})
test('preempt197 generic key parameter needs a key-shaped value', () => {
  for (const url of ['https://h.example/?key=value', 'https://h.example/?key=1', 'https://h.example/#key=value', 'https://h.example/a;key=value', 'https://h.example/?key=name&sort=asc', 'https://h.example/?key=YOUR_API_KEY']) {
    assert.equal(assertPublicAIFile('README.md', url), false, url)
  }
  for (const url of [`https://h.example/?key=${marker}`, 'https://h.example/?key=AIzaSyA1b2C3d4E5f6G7h8I9j0', `https://h.example/#key=${hex}`, `https://h.example/a;key=${marker}`]) {
    assert.equal(assertPublicAIFile('README.md', url), true, url)
  }
})

// --- Linear scan budgets ------------------------------------------------------
const budgets = [
  ['README.md', "'https://h/?token=$T' + ')'.repeat(131072)", false],
  ['README.md', "'https://h/' + '('.repeat(65536) + ')'.repeat(65536) + '.'", false],
  ['README.md', "'https://h/' + '\\u3002'.repeat(131072)", false],
  ['README.md', "'https://h/?key=abcdefgh1&'.repeat(9362)", true],
  ['Dockerfile', "'RUN [' + '\"a\",'.repeat(32768) + '\"b\"]'", false],
  ['Dockerfile', "'HEALTHCHECK' + ' --a=b'.repeat(21845)", false],
  ['run.sh', "'echo a | '.repeat(14563) + 'docker login --password-stdin'", true],
  ['run.sh', "'x ' + ') '.repeat(65536)", false],
  ['run.sh', "'docker run ' + '-e A=b '.repeat(18724)", false],
  ['run.sh', "'curl -K '.repeat(16384)", false]
]
for (const [path, expression, expected] of budgets) {
  test('preempt197/220 linear budget ' + path + ' ' + expression.slice(0, 40), () => {
    const privacy = require.resolve('../../../libs/remix-code-reader/src/services/aiFilePrivacy.js')
    const code = `const { assertPublicAIFile: check } = require(${JSON.stringify(privacy)}); require('node:assert/strict').equal(check(${JSON.stringify(path)}, ${expression}), ${expected})`
    const result = spawnSync(process.execPath, ['-e', code], { timeout: 3000, encoding: 'utf8' })
    assert.equal(result.error?.code, undefined, 'original 3s budget')
    assert.equal(result.status, 0, result.stderr)
  })
}
