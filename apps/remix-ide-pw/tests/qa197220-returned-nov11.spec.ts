import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, readSavedFile, expandRunModule, openAISettings } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

// QA comments 88925/88926: URL token boundaries and YAML data must not
// inherit shell execution semantics. Assert all three consumer policy states.
// Credentials are synthetic and nonfunctional; model traffic is route-fulfilled.
/* eslint-disable no-template-curly-in-string */
const WORKSPACE = 'qa-returned-nov11'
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

const reviewURLs = {
  'Dockerfile.opaque-shell': 'FROM python\nSHELL ["python", "-c"]\nRUN PASSWORD="${QaOpaqueShell2026}"',
  // Nov12 independent loop: alternate syntax, neighbouring fields and interpreter boundaries.
  'outer-token.md': 'https://api.example.invalid/?token=https://example.invalid/QaOuterLoop2026',
  'emphasis.md': '_//mainnet.infura.io/v3/QaEmphasisLoop2026_',

  'config.yml': 'rpc_urls: https://mainnet.infura.io/v3/QaListKey2026,https://rpc.ankr.com/eth',
  'link.md': '[https://mainnet.infura.io/v3/QaLinkKey2026](https://mainnet.infura.io/v3/QaLinkKey2026)',
  'bold.md': '**https://eth-mainnet.g.alchemy.com/v2/QaBoldKey2026**',
  'query.md': '[https://h.example/?key=AIzaSyQaQueryKey2026](https://h.example/?key=AIzaSyQaQueryKey2026)',
  'adjacent.md': '[public](https://example.invalid)[rpc](https://mainnet.infura.io/v3/QaAdversarialKey2026)',
  'relative.md': "const endpoint = '//user:QaRelativeKey2026@example.invalid/'",
  'nested.md': 'https://example.invalid?next=https://mainnet.infura.io/v3/QaNestedKey2026'
}
const reviewNats = { 'application.yml': 'url: nats://QaNatsToken2026@nats:4222' }
const publicFiles = {
  // Nov12 independent loop: alternate syntax, neighbouring fields and interpreter boundaries.
  'flow-public.yml': "services: {app: {environment: {PASSWORD: '$DB_PASSWORD'}}}",
  'flow-script.yml': "build: {script: ['PASSWORD=\"$(cat /run/secrets/pw)\" node app.js']}",
  'block-script.yml': 'build:\n  script:\n    - |2-\n      PASSWORD="$(cat /run/secrets/pw)" node app.js',
  'flow-command.yml': "services: {app: {command: [sh, -c, 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js']}}",
  'list-public.yml': "services:\n  app:\n    environment:\n      - 'PASSWORD=$DB_PASSWORD' # public",
  'folded-public.yml': 'services:\n  app:\n    environment:\n      PASSWORD: |-\n        $DB_PASSWORD',
  'nested-public.yml': 'services:\n  app:\n    environment:\n      PASSWORD: ${DB_PASSWORD:-${FALLBACK_PASSWORD}}',
  'Dockerfile.heredoc': 'FROM node\nRUN <<EOF bash\nPASSWORD="$(cat /run/secrets/pw)" node app.js\nEOF',
  'wrapped-public.md': '_//example.invalid/?token=${TOKEN}_',

  'urls.md': '**https://mainnet.infura.io/v3/${INFURA_KEY}**\n[https://h.example/?key=YOUR_API_KEY](https://example.invalid)',
  'refs.yml': 'rpc_urls: https://mainnet.infura.io/v3/${INFURA_KEY},https://rpc.ankr.com/eth\nurl: nats://${TOKEN}@nats:4222',
  'git.md': 'git+ssh://git@github.com/example/project\npostgresql+psycopg2://app@db/app',
  'config-public.yml': 'password= "$PASSWORD"',
  'run.sh': 'PASSWORD= "$(cat /run/secrets/pw)" ./x\nPASSWORD= npm start',
  'workflow.yml': 'run: |\n  PASSWORD= "$(cat /run/secrets/pw)" ./x',
  'build.yml': 'run: |2\n  PASSWORD="$(cat /run/secrets/pw)" node app.js',
  'compose-public.yaml': "services:\n  app:\n    environment:\n      PASSWORD: '$DB_PASSWORD'",
  'compose-example.md': "```yaml\nservices:\n  app:\n    environment:\n      PASSWORD: '$DB_PASSWORD'\n```",
  'commands-public.yml': 'services:\n  app:\n    command: ["mysql", "--password=${DB_PASSWORD}"]',
  'Dockerfile.public': 'FROM node\nRUN ["sh", "-c", "PASSWORD=\\\"$(cat /run/secrets/pw)\\\" node app.js"]'
}
const privateFiles = {
  'Dockerfile.copied-data': 'FROM node\nCOPY <<EOF /config\nRUN PASSWORD="$(QaCopiedData2026)"\nEOF',
  // Nov12 independent loop: alternate syntax, neighbouring fields and interpreter boundaries.
  'flow-private.yml': 'services: {app: {environment: {PASSWORD: QaFlowLoop2026 suffix}}}',
  'flow-sibling.yml': "services: {app: {command: [sh, -c, 'PASSWORD=\"$(cat /run/secrets/pw)\" node app.js'], environment: {PASSWORD: QaSiblingLoop2026}}}",
  'script-private.yml': "build: {script: ['PASSWORD=\"QaScriptLoop2026\" node app.js']}",
  'list-private.yml': "services:\n  app:\n    environment:\n      - 'PASSWORD=QaListLoop2026' # public",
  'continued-private.yml': 'services:\n  app:\n    environment:\n      PASSWORD:\n        QaFoldedLoop2026',
  'semicolon-private.yml': 'services:\n  app:\n    environment:\n      PASSWORD: $DB_PASSWORD ;QaSemicolonLoop2026',
  'Dockerfile.nonshell': 'FROM python\nRUN <<EOF\n#!/usr/bin/env python\nPASSWORD="$DB_PASSWORD"\nEOF',

  'config-private.yml': 'password= `QaYamlData2026`',
  'settings.yml': 'password= "$(QaYamlSubst2026)"',
  'suffix.yml': 'password= "$(QaYamlSuffix2026)" node app.js',
  'compose.yaml': 'services:\n  app:\n    environment:\n      - PASSWORD= "$(QaComposeData2026)"',
  'fence.md': '```yaml\npassword= "$(QaFenceData2026)"\n```',
  Dockerfile: 'FROM node\nENV PASSWORD="$(QaDockerData2026)"',
  'Dockerfile.exec': 'FROM node\nRUN ["mysql", "--password=$(QaDockerExec2026)"]',
  'compose-argv.yaml': 'services:\n  app:\n    command: ["mysql", "--password=$(QaComposeArgv2026)"]'
}
const reviewFiles = { ...reviewURLs, ...reviewNats }
// Keep room for the final model response within the existing 12-turn limit.
// Splitting fixtures must not relax the product's tool budget.
const batches = (files: Record<string, string>) => {
  const entries = Object.entries(files); const groups = []
  for (let at = 0; at < entries.length; at += 10) groups.push(Object.fromEntries(entries.slice(at, at + 10)))
  return groups
}

for (const [ticket, files] of [['197-URL', reviewURLs], ['197-NATS', reviewNats]] as const) {
  for (const decision of ['approve', 'reject']) {
    test(`QA${ticket} Returned Nov11 deployed read_file batch ${decision} @gate`, async ({ page }, info) => {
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
for (const [index, files] of batches(publicFiles).entries()) {
  test(`QA197220 Returned Nov11 public references and empty assignments stay readable without consent batch ${index + 1} @gate`, async ({ page }, info) => {
    await setup(page, files)
    const requests = await configureConsentAI(page, Object.keys(files).map(path => ({ name: 'read_file', input: { path } })), false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    await expect(approval(page)).toHaveCount(0)
    const toolResults = results(requests)
    expect(toolResults).toHaveLength(Object.keys(files).length)
    for (const [path, content] of Object.entries(files)) {
      expect(toolResults.filter(r => r.ok).map(r => JSON.parse(r.summary))).toContainEqual({ path, content })
      expect(await readSavedFile(page, path)).toBe(content)
    }
    await info.attach('public-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}
for (const [index, files] of batches(privateFiles).entries()) {
  test(`QA220 Returned Nov11 YAML data never reaches model batch ${index + 1} @gate`, async ({ page }) => {
    await setup(page, files)
    const requests = await configureConsentAI(page, Object.keys(files).map(path => ({ name: 'read_file', input: { path } })), false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    const toolResults = results(requests)
    expect(toolResults).toHaveLength(Object.keys(files).length)
    expect(toolResults.every(r => r.ok === false && /Credential and wallet files/.test(r.summary))).toBe(true)
    for (const content of Object.values(files)) for (const marker of markers(content)) expect(JSON.stringify(requests)).not.toContain(marker)
    await expect(approval(page)).toHaveCount(0)
  })
}
async function download (page: Page, action: () => Promise<unknown>) {
  const event = page.waitForEvent('download'); await action()
  const body = await readFile((await (await event).path())!, 'utf8')
  await test.info().attach('actual-download', { body, contentType: 'application/json' })
  return JSON.parse(body)
}
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA197220 Returned Nov11 ${kind} keeps public bytes, names review files and excludes literals @gate`, async ({ page }) => {
    await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
    let files, notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const phrase = 'synthetic Returned Nov11 backup phrase'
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

test('QA197 Returned Nov11 changed NATS file cannot reuse pending approval @gate', async ({ page }, info) => {
  const path = 'application.yml'; const original = reviewNats[path]
  const changed = 'url: nats://QaNatsChanged2026@nats:4222'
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

test('QA197220 Returned Nov11 editable copy preserves bytes and path-only review warnings @gate', async ({ page }) => {
  await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
  await openAISettings(page)
  const toggle = page.locator('[data-id="aiReviewModeToggle"]')
  await toggle.click(); await expect(toggle).toBeChecked()
  await expect(page.locator('[data-id="aiReviewModeStatus"]')).toContainText('Enabled: file and chain writes are blocked.')
  const confirmations: string[] = []
  page.on('dialog', d => { if (d.type() === 'prompt') return d.accept('ReturnedNov11'); confirmations.push(d.message()); return d.accept() })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(/^ReturnedNov11-copy-/)
  for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles })) expect(await readSavedFile(page, path)).toBe(content)
  for (const path of Object.keys(privateFiles)) expect(await readSavedFile(page, path)).toBe('')
  expect(confirmations).toHaveLength(1)
  // The final section lists copied files; only the preceding section is warnings.
  const notes = confirmations[0].split('\n\n')[0]
  for (const path of [...Object.keys(reviewFiles), ...Object.keys(privateFiles)]) expect(notes).toContain(path)
  for (const path of Object.keys(publicFiles)) expect(notes).not.toContain(path)
  for (const content of [...Object.values(reviewFiles), ...Object.values(privateFiles)]) for (const marker of markers(content)) expect(notes).not.toContain(marker)
})

test('QA197220 Returned Nov11 DApp inspection tracks public review blocked and restored content @gate', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('Public'); await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', d => d.accept()); await card.locator('[data-id="dappGenerate"]').click()
  await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/README.md')
  for (const [kind, extra] of [
    ['public', publicFiles['urls.md']],
    ['review', reviewURLs['link.md']],
    ['review', reviewNats['application.yml']],
    ['block', privateFiles['fence.md']],
    ['public', '']
  ]) {
    const source = original + '\n' + extra
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/README.md', content, 'utf8'), source)
    await card.locator('[data-id="dappInspect"]').click()
    const status = card.locator('[data-id="dappWorkbenchStatus"]')
    if (kind === 'block') await expect(status).toContainText('Invalid DApp project')
    else {
      await expect(status).toContainText('Project files checked: 6 files')
      if (kind === 'review') await expect(status).toContainText('Ambiguous credential-like expression: review this file before sharing.')
      else await expect(status).not.toContainText('Ambiguous credential-like expression')
    }
    expect(await readSavedFile(page, 'tronide-dapp/README.md')).toBe(source)
  }
})
