import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, readSavedFile, expandRunModule, openAISettings } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

// QA returns of 2026-11-11 (197 Redis userinfo, 220 argument/curl/token/Dockerfile/
// fence/stdin boundaries, 286 attached and mis-spaced values) on the deployed IDE.
// Credentials are synthetic and nonfunctional; model traffic is route-fulfilled.
/* eslint-disable no-template-curly-in-string */
const WORKSPACE = 'qa-nov11'
async function setup (page: Page, files: Record<string, string>) {
  await blockCompilerSources(page)
  await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(([root, files]) => {
    const fs = (window as any).remixFileSystem
    if (fs.existsSync(root)) throw Error('Do not overwrite existing workspace')
    fs.mkdirSync(root)
    for (const [name, content] of Object.entries(files as Record<string, string>)) fs.writeFileSync(root + '/' + name, content, 'utf8')
  }, ['/.workspaces/' + WORKSPACE, files] as const)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' }); await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption(WORKSPACE)
  await expect(page.locator('#workspacesSelect')).toHaveValue(WORKSPACE)
  await expect(page.locator('#workspacesSelect')).toBeEnabled()
}
const results = (requests: any[]) => {
  const replies = new Map<string, any>()
  for (const request of requests) {
    for (const message of request.messages || []) {
      if (message.role !== 'tool') continue
      const envelope = JSON.parse(message.content)
      expect(envelope.boundary.type).toBe('tronide_untrusted_tool_output')
      if (replies.has(message.tool_call_id)) expect(envelope.result).toEqual(replies.get(message.tool_call_id))
      replies.set(message.tool_call_id, envelope.result)
    }
  }
  return [...replies.values()]
}
const approval = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') })
const markers = (content: string) => content.match(/Qa[A-Za-z0-9]+/g) || []

const review197 = {
  'application.yml': 'spring:\n  data:\n    redis:\n      url: redis://QaRedisLone2026@cache:6379',
  'secure.yml': 'url: rediss://QaRedisTls2026@cache:6380',
  'redis-password.md': 'redis://:QaRedisPassword2026@cache:6379'
}
const review220args = {
  'docker-env.sh': 'docker run -e PASSWORD=QaDockerEnv2026 img',
  'build-arg.sh': 'docker build --build-arg API_KEY=QaBuildArg2026 .',
  'make-arg.sh': 'make deploy PASSWORD=QaMakeArg2026',
  'helm.sh': 'helm install x ./chart --set password=QaHelmSet2026'
}
const review220sinks = {
  'stripe.sh': 'curl -u sk_live_QaStripeKey2026: https://api.stripe.com',
  'curl-long.sh': 'curl --user=QaLongUser2026: https://example.invalid',
  'token-output.sh': 'TOKEN=$(echo QaTokenOutput2026)',
  'github-token.sh': 'GITHUB_TOKEN=$(echo QaGithubToken2026)',
  Dockerfile: 'FROM node\nRUN curl -u qa:QaDockerRun2026 https://h',
  'fence.md': '```yaml\npassword: QaYamlFence2026\n```',
  'stdin.sh': 'echo QaStdinLogin2026 | docker login -u qa --password-stdin'
}
const review286 = {
  'subst.sh': 'PASSWORD= $(echo QaMisSpaced2026)',
  'docs-array.md': '```bash\nPASSWORD=(QaArrayFence2026)\n```'
}
const publicFiles = {
  'Dockerfile.public': 'FROM node\nARG PASSWORD\nRUN PASSWORD="$PASSWORD" ./setup',
  'docker-ref.sh': 'docker run -e API_KEY="$API_KEY" img\ndocker build --build-arg API_KEY=$API_KEY .',
  'curl-user.sh': 'curl -u qa: https://h\ncurl -u "$STRIPE_KEY:" https://h',
  'empty.sh': 'PASSWORD= npm start\nPASSWORD="" npm start\nPASSWORD= "$PW" ./x',
  'redis.md': 'redis://default:@cache:6379/0\nredis://${REDIS_PASSWORD}@cache:6379\nrediss://cache:6380',
  'urls.md': 'See https://mainnet.infura.io/v3/${INFURA_KEY}.\nRPC: `https://eth-mainnet.g.alchemy.com/v2/<API_KEY>`\npostgresql+psycopg2://app@db/app'
}
const privateFiles = {
  'array.sh': 'PASSWORD=(QaArrayLiteral2026)',
  'quoted-array.sh': 'API_KEY=("QaQuotedArray2026")',
  'brace.sh': 'PRIVATE_KEY={QaBrace2026}',
  'here-string.sh': 'PASSWORD=<<<QaHereString2026',
  'quoted.sh': 'PASSWORD= "QaQuotedSpace2026"',
  'single.sh': "PASSWORD= 'QaSingleSpace2026'",
  'backtick.sh': 'PASSWORD= `echo QaBacktick2026`',
  '.env': 'PASSWORD=QaPrivatePath2026'
}
const reviewFiles = { ...review197, ...review220args, ...review220sinks, ...review286 }

for (const [ticket, files] of [['197', review197], ['220-arguments', review220args], ['220-sinks', review220sinks], ['286', review286]] as const) {
  for (const decision of ['approve', 'reject']) {
    test(`QA${ticket} Nov11 deployed read_file batch ${decision} @gate`, async ({ page }, info) => {
      await setup(page, files)
      const paths = Object.keys(files)
      const requests = await configureConsentAI(page, paths.map(path => ({ name: 'read_file', input: { path } })), false)
      for (let index = 0; index < paths.length; index++) {
        const path = paths[index]; const modal = approval(page).filter({ hasText: 'File: ' + path })
        await expect(modal).toContainText(path)
        for (const pending of paths.slice(index)) for (const marker of markers(files[pending])) expect(JSON.stringify(requests)).not.toContain(marker)
        await modal.getByRole('button', { name: decision === 'reject' ? 'Reject' : 'Send this file', exact: true }).click()
        await expect(modal).toHaveCount(0)
      }
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      const toolResults = results(requests)
      expect(toolResults).toHaveLength(paths.length)
      if (decision === 'reject') expect(toolResults.every(r => r.ok === false)).toBe(true)
      for (const [path, content] of Object.entries(files)) {
        expect(await readSavedFile(page, path)).toBe(content)
        if (decision === 'approve') expect(toolResults.filter(r => r.ok).map(r => JSON.parse(r.summary))).toContainEqual({ path, content })
        else for (const marker of markers(content)) expect(JSON.stringify(requests)).not.toContain(marker)
      }
      await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
    })
  }
}
test('QA197220286 Nov11 public references and empty assignments stay readable without consent @gate', async ({ page }, info) => {
  await setup(page, publicFiles)
  const requests = await configureConsentAI(page, Object.keys(publicFiles).map(path => ({ name: 'read_file', input: { path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  await expect(approval(page)).toHaveCount(0)
  const toolResults = results(requests)
  expect(toolResults).toHaveLength(Object.keys(publicFiles).length)
  for (const [path, content] of Object.entries(publicFiles)) {
    expect(toolResults.filter(r => r.ok).map(r => JSON.parse(r.summary))).toContainEqual({ path, content })
    expect(await readSavedFile(page, path)).toBe(content)
  }
  await info.attach('public-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})
test('QA286 Nov11 attached and mis-spaced literals never reach model @gate', async ({ page }) => {
  await setup(page, privateFiles)
  const requests = await configureConsentAI(page, Object.keys(privateFiles).map(path => ({ name: 'read_file', input: { path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  const toolResults = results(requests)
  expect(toolResults).toHaveLength(Object.keys(privateFiles).length)
  expect(toolResults.every(r => r.ok === false && /Credential and wallet files/.test(r.summary))).toBe(true)
  for (const content of Object.values(privateFiles)) for (const marker of markers(content)) expect(JSON.stringify(requests)).not.toContain(marker)
  await expect(approval(page)).toHaveCount(0)
})
async function download (page: Page, action: () => Promise<unknown>) { const event = page.waitForEvent('download'); await action(); return JSON.parse(await readFile((await (await event).path())!, 'utf8')) }
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA197220286 Nov11 ${kind} keeps public bytes, names review files and excludes literals @gate`, async ({ page }) => {
    await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
    let files, notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const phrase = 'synthetic Nov11 backup phrase'
      await card.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase); await card.locator('[data-id="encryptedSyncUnlock"]').click()
      await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled(); await card.locator('[data-id="encryptedSyncQueue"]').click()
      await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
      const queue = await download(page, () => card.locator('[data-id="encryptedSyncDownload"]').click()); files = (await decryptSyncPayload(queue[0].envelope, { passphrase: phrase })).files; notice = card.locator('[data-id="encryptedSyncOmissions"]')
    } else {
      await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const bundle = await download(page, async () => { await page.locator(kind === 'portable' ? '[data-id="landingWorkspaceBundleExport"]' : '[data-id="landingProjectBundleExport"]').click(); if (kind === 'project') await page.locator('#modal-footer-ok').click() })
      files = kind === 'portable' ? bundle.files : bundle.source.files; notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    expect(files).toEqual({ ...publicFiles, ...reviewFiles })
    for (const path of Object.keys(reviewFiles)) await expect(notice).toContainText(path)
    for (const path of Object.keys(privateFiles)) await expect(notice).toContainText(path)
    for (const path of Object.keys(publicFiles)) await expect(notice).not.toContainText(path)
    for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles, ...privateFiles })) expect(await readSavedFile(page, path)).toBe(content)
  })
}

test('QA197 Nov11 changed Redis file cannot reuse pending approval @gate', async ({ page }, info) => {
  const path = 'application.yml'; const original = review197[path]
  const changed = 'url: redis://QaRedisChanged2026@cache:6379'
  await setup(page, { [path]: original })
  const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path } }], false)
  const modal = approval(page); await expect(modal).toContainText(path)
  await page.evaluate(({ path, changed, workspace }) => (window as any).remixFileSystem.writeFileSync('/.workspaces/' + workspace + '/' + path, changed, 'utf8'), { path, changed, workspace: WORKSPACE })
  await modal.getByRole('button', { name: 'Send this file', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(results(requests)).toHaveLength(1); expect(results(requests)[0].ok).toBe(false)
  for (const marker of [...markers(original), ...markers(changed)]) expect(JSON.stringify(requests)).not.toContain(marker)
  expect(await readSavedFile(page, path)).toBe(changed)
  await info.attach('stale-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})

test('QA197220286 Nov11 editable copy preserves bytes and path-only review warnings @gate', async ({ page }) => {
  await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
  await openAISettings(page)
  const toggle = page.locator('[data-id="aiReviewModeToggle"]')
  await toggle.click(); await expect(toggle).toBeChecked()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Enabled: file and chain writes are blocked.')
  const confirmations: string[] = []
  page.on('dialog', d => { if (d.type() === 'prompt') return d.accept('Nov11'); confirmations.push(d.message()); return d.accept() })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(/^Nov11-copy-/)
  for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles })) expect(await readSavedFile(page, path)).toBe(content)
  for (const path of Object.keys(privateFiles)) expect(await readSavedFile(page, path)).toBe('')
  expect(confirmations).toHaveLength(1)
  // The final section lists copied files; only the preceding section is warnings.
  const notes = confirmations[0].split('\n\n')[0]
  for (const path of [...Object.keys(reviewFiles), ...Object.keys(privateFiles)]) expect(notes).toContain(path)
  for (const path of Object.keys(publicFiles)) expect(notes).not.toContain(path)
  for (const content of [...Object.values(reviewFiles), ...Object.values(privateFiles)]) for (const marker of markers(content)) expect(notes).not.toContain(marker)
})

test('QA197220286 Nov11 DApp inspection tracks public review blocked and restored content @gate', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('Public'); await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', d => d.accept()); await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  for (const [kind, extra] of [
    ['public', 'execSync("PASSWORD= npm start");'],
    ['review', 'const redis = "redis://QaDappRedis2026@cache:6379";'],
    ['review', 'execSync("docker run -e PASSWORD=QaDappArgument2026 img");'],
    ['review', 'execSync("GITHUB_TOKEN=$(echo QaDappToken2026)");'],
    ['review', 'execSync("PASSWORD= $(echo QaDappMisSpaced2026)");'],
    ['block', 'const password = "QaDappLiteral2026";'],
    ['public', '']
  ]) {
    const source = original + '\n' + extra
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), source)
    await card.locator('[data-id="dappInspect"]').click()
    const status = card.locator('[data-id="dappWorkbenchStatus"]')
    if (kind === 'block') await expect(status).toContainText('Invalid DApp project')
    else {
      await expect(status).toContainText('Project files checked: 6 files')
      if (kind === 'review') await expect(status).toContainText('Ambiguous credential-like expression: review this file before sharing.')
      else await expect(status).not.toContainText('Ambiguous credential-like expression')
    }
    expect(await readSavedFile(page, 'tronide-dapp/app.js')).toBe(source)
  }
})
