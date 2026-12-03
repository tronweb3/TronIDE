import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, useBuiltinCompiler, readSavedFile, expandRunModule, openAISettings } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

async function setup (page: Page, files: Record<string, string>, compiler = false) {
  if (compiler) await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, r => r.abort())
  else await blockCompilerSources(page)
  await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(files => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/qa-returned-nov10'
    if (fs.existsSync(root)) throw Error('Do not overwrite existing workspace')
    fs.mkdirSync(root)
    for (const [name, content] of Object.entries(files)) {
      let dir = root
      for (const part of name.split('/').slice(0, -1)) { dir += '/' + part; if (!fs.existsSync(dir)) fs.mkdirSync(dir) }
      fs.writeFileSync(root + '/' + name, content, 'utf8')
    }
  }, files)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' }); await expect(page.locator('[data-id="filePanelFileExplorerTree"]')).toBeVisible()
  await page.locator('#workspacesSelect').selectOption('qa-returned-nov10')
  if (compiler) {
    await page.locator('[data-id="treeViewLitreeViewItemPublic.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  }
}
const results = (requests: any[]) => requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => { try { const data = JSON.parse(m.content); return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data } catch { return { summary: m.content } } }))
const approval = (page: Page) => page.locator('.ant-modal-confirm:visible').filter({ has: page.locator('[data-id="ai-tool-approval-body"]') })
// These are synthetic, nonfunctional credentials; model traffic is route-fulfilled.
// Lexical unit tests cover the grammar product. Here every real consumer must
// preserve bytes, show exact-file consent, and keep rejected/private data out.
/* eslint-disable no-template-curly-in-string */
const urlFiles197 = {
  'diff.md': '+https://h/?token=QaDiff2026',
  'steps.md': '步骤1.https://h/?token=QaStep2026',
  'http-user.md': 'https://QaHttpToken2026@h/'
}
const urlFiles285 = {
  'fragment.md': 'https://h/#access_token=QaFragment2026&state=/home?tab=1',
  'infura.md': 'wss://mainnet.infura.io/ws/v3/QaWebsocket2026'
}
const shellFiles = {
  'prompt.md': '$ curl -u qa:QaPrompt2026 https://h',
  'continuation.sh': 'cu\\\nrl -u qa:QaContinuation2026 https://h',
  'workflow.yml': 'run: curl -u qa:QaWorkflow2026 https://h',
  'path.sh': '/usr/bin/curl -u qa:QaPath2026 https://h',
  'control.sh': 'if true; then curl -U qa:QaControl2026 https://h; fi',
  'exec.js': 'execSync(\'sh -c "curl -u qa:QaExec2026 https://h"\');'
}
const nestedFiles = {
  'mysql.sh': 'PASSWORD=$(mysql -u root -pQaMysql2026 -e x)',
  'sshpass.sh': 'PASSWORD=$(sshpass -v -p QaSshpass2026 ssh host)',
  'wrapper.sh': 'PASSWORD=$(time curl -u qa:QaWrapper2026 https://h)',
  'docker.sh': 'docker login -u qa -p QaDocker2026',
  'attached.sh': 'curl -suqa:QaAttached2026 https://h',
  'mixed.yml': "API_KEY: ${{ secrets['K'] }}QaSuffix2026"
}
const makeFiles = {
  Makefile: 'PASSWORD := $(shell printf QaMakeLiteral2026)',
  GNUmakefile: 'all:\n\tTOKEN=$$(echo QaMakeRecipe2026) ./x',
  'make-docs.md': '```makefile\nPASSWORD := $(shell printf QaMakeDocs2026)\n```'
}
const publicFiles = {
  'Makefile.public': 'PASSWORD := $(shell cat /run/secrets/password)\nall:\n\tTOKEN=$$(printf "%s" "$$TOKEN") ./x',
  'Public.sol': 'pragma solidity ^0.8.0; contract Public {}',
  'package.json': JSON.stringify({ repository: 'git+ssh://git@github.com/org/repo' }),
  '.gitmodules': '[submodule "lib"]\nurl = ssh://git@github.com/org/repo',
  'database.md': 'postgres://postgres@db:5432/app\nmongodb+srv://reader@db/app',
  'ref.sh': 'curl -u "$USER:$PASS" https://h\nmysql --password -e x\nmysql --password public_db\ntool --api-key-file=key.txt\ngrep password: f\n# password: see vault',
  'child.sh': 'PASSWORD=$(sh -c \'echo $PASSWORD\')',
  'actions.yml': "API_KEY: ${{ secrets['K'] }}",
  'ref.md': 'wss://mainnet.infura.io/ws/v3/${API_KEY}\nhttps://h/#access_token=${TOKEN}&state=/home?tab=1'
}
const reviewFiles = { ...urlFiles197, ...urlFiles285, ...shellFiles, ...nestedFiles, ...makeFiles }
const privateFiles = {
  'backtick.sh': 'PASSWORD=`time curl -u qa:QaBacktickCommand2026 https://h`',
  'literal.yml': 'password: "`QaBacktick2026`"',
  'literal.ini': 'password = `QaIni2026`',
  'literal.toml': 'password = "$(QaToml2026)"',
  '.env': 'QA_MARKER=QaEnv2026'
}
for (const [ticket, files] of [['197', urlFiles197], ['285', urlFiles285], ['220-command', shellFiles], ['220-nested', nestedFiles], ['220-make', makeFiles]] as const) {
  for (const decision of ['approve', 'reject']) {
    test(`QA${ticket} ReturnedNov10 deployed read_file batch ${decision} @gate`, async ({ page }, info) => {
      await setup(page, files)
      const paths = Object.keys(files)
      const requests = await configureConsentAI(page, paths.map(path => ({ name: 'read_file', input: { path } })), false)
      for (let index = 0; index < paths.length; index++) {
        const path = paths[index]; const modal = approval(page).filter({ hasText: 'File: ' + path })
        await expect(modal).toContainText(path)
        for (const pending of paths.slice(index)) for (const marker of files[pending].match(/Qa[A-Za-z0-9]+|11223344556677889900aabbccddeeff/g) || []) expect(JSON.stringify(requests)).not.toContain(marker)
        await modal.getByRole('button', { name: decision === 'reject' ? 'Reject' : 'Send this file', exact: true }).click()
        await expect(modal).toHaveCount(0)
      }
      await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
      const toolResults = results(requests)
      for (const [path, content] of Object.entries(files)) {
        expect(await readSavedFile(page, path)).toBe(content)
        if (decision === 'approve') expect(toolResults.some(r => r.ok && r.summary.includes(JSON.stringify(content).slice(1, -1)))).toBe(true)
        else for (const marker of content.match(/Qa[A-Za-z0-9]+|11223344556677889900aabbccddeeff/g) || []) expect(JSON.stringify(requests)).not.toContain(marker)
      }
      await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
    })
  }
}
test('QA197220285 ReturnedNov10 public references stay readable without consent @gate', async ({ page }, info) => {
  await setup(page, publicFiles)
  const requests = await configureConsentAI(page, Object.keys(publicFiles).map(path => ({ name: 'read_file', input: { path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  await expect(approval(page)).toHaveCount(0)
  for (const content of Object.values(publicFiles)) expect(results(requests).some(r => r.ok && r.summary.includes(JSON.stringify(content).slice(1, -1)))).toBe(true)
  await info.attach('public-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})
test('QA285 ReturnedNov10 changed file cannot reuse pending approval @gate', async ({ page }) => {
  await setup(page, { 'fragment.md': urlFiles285['fragment.md'] })
  const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: 'fragment.md' } }], false)
  const modal = approval(page); await expect(modal).toContainText('fragment.md')
  await page.evaluate(() => (window as any).remixFileSystem.writeFileSync('/.workspaces/qa-returned-nov10/fragment.md', 'Changed public file', 'utf8'))
  await modal.getByRole('button', { name: 'Send this file', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(JSON.stringify(requests)).not.toContain('QaFragment2026')
})
test('QA220 ReturnedNov10 backtick literal and private path never reach model @gate', async ({ page }) => {
  await setup(page, privateFiles)
  const requests = await configureConsentAI(page, Object.keys(privateFiles).map(path => ({ name: 'read_file', input: { path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  for (const marker of ['QaBacktick2026', 'QaBacktickCommand2026', 'QaIni2026', 'QaToml2026', 'QaEnv2026']) expect(JSON.stringify(requests)).not.toContain(marker)
  await expect(approval(page)).toHaveCount(0)
})
async function download (page: Page, action: () => Promise<unknown>) { const event = page.waitForEvent('download'); await action(); return JSON.parse(await readFile((await (await event).path())!, 'utf8')) }
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA220 ReturnedNov10 ${kind} preserves refs, names review files and excludes raw secrets @gate`, async ({ page }) => {
    await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
    let files, notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const phrase = 'synthetic ReturnedNov10 backup phrase'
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
    for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles, ...privateFiles })) expect(await readSavedFile(page, path)).toBe(content)
  })
}
test('QA220 ReturnedNov10 editable copy uses the same byte-preserving credential policy @gate', async ({ page }) => {
  await setup(page, { ...publicFiles, ...reviewFiles, ...privateFiles })
  await openAISettings(page); await page.locator('[data-id="aiReviewModeToggle"]').check()
  const confirmations: string[] = []; page.on('dialog', d => { if (d.type() === 'prompt') return d.accept('ReturnedNov10'); confirmations.push(d.message()); return d.accept() })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(/^ReturnedNov10-copy-/)
  for (const [path, content] of Object.entries({ ...publicFiles, ...reviewFiles })) expect(await readSavedFile(page, path)).toBe(content)
  for (const path of Object.keys(privateFiles)) expect(await readSavedFile(page, path)).toBe('')
  expect(confirmations).toHaveLength(1); for (const path of [...Object.keys(reviewFiles), ...Object.keys(privateFiles)]) expect(confirmations[0]).toContain(path)
})

test('QA220 ReturnedNov10 DApp inspection shares URL/option/reference/raw-secret decisions @gate', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'); await card.locator('[data-id="dappContractName"]').fill('Public'); await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', d => d.accept()); await card.locator('[data-id="dappGenerate"]').click(); await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  for (const [kind, example] of [
    ['reference', 'execSync(\'curl -u "$USER:$PASS" https://h\');'],
    ['literal', "execSync('time curl -U qa:QaOptionLiteral2026 https://h');"],
    ['url', 'const endpoint="+https://node.example?token=QaUrlLiteral2026";'],
    ['fragment', 'const endpoint="https://h/#access_token=QaFragment2026&state=/home?tab=1";'],
    ['websocket', 'const endpoint="wss://mainnet.infura.io/ws/v3/QaWebsocket2026";'],
    ['raw-secret', 'const password=`QaBacktick2026`;']
  ]) {
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), original + '\n' + example)
    await card.locator('[data-id="dappInspect"]').click()
    const status = card.locator('[data-id="dappWorkbenchStatus"]')
    if (kind === 'raw-secret') await expect(status).toContainText('Invalid DApp project')
    else {
      await expect(status).toContainText('Project files checked: 6 files')
      if (kind === 'reference') await expect(status).not.toContainText('Ambiguous credential-like expression')
      else await expect(status).toContainText('Ambiguous credential-like expression: review this file before sharing.')
    }
  }
})
for (const kind of ['parentheses', 'nested']) {
  test(`QA220 ReturnedNov10 production export ${kind} preserves bytes within the original scan budget @gate`, async ({ page }, info) => {
    const files = kind === 'parentheses'
      ? { 'large.md': '[doc](https://h/)' + ')'.repeat(131072) + 'X' }
      : { 'large.sh': 'PASSWORD=' + '$(echo '.repeat(8000) + '$TOKEN' + ')'.repeat(8000) }
    await setup(page, files)
    await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const start = performance.now()
    const bundle = await download(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
    const elapsed = performance.now() - start
    expect(bundle.files).toEqual(files); expect(elapsed).toBeLessThan(3000)
    await info.attach('production-export-budget', { body: JSON.stringify({ kind, bytes: Object.values(files).reduce((sum, value) => sum + value.length, 0), elapsedMs: elapsed, budgetMs: 3000 }), contentType: 'application/json' })
  })
}

test('QA220 ReturnedNov10 production data-field scan remains bounded without a comment @gate', async ({ page }, info) => {
  const head = 'password: "$PASSWORD'; const tail = 'not-reference"'
  const content = head + ' '.repeat(260000 - head.length - tail.length) + tail
  const publicSource = 'pragma solidity ^0.8.0; contract Public {}'
  await setup(page, { 'Public.sol': publicSource, 'large.yml': content })
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  const start = performance.now()
  const bundle = await download(page, () => page.locator('[data-id="landingWorkspaceBundleExport"]').click())
  const elapsed = performance.now() - start
  expect(bundle.files).toEqual({ 'Public.sol': publicSource }); expect(elapsed).toBeLessThan(3000)
  await expect(page.locator('[data-shared="tooltipPopup"]').last()).toContainText('large.yml')
  expect(await readSavedFile(page, 'large.yml')).toBe(content)
  await info.attach('production-export-budget', { body: JSON.stringify({ kind: 'data-field', bytes: content.length, elapsedMs: elapsed, budgetMs: 3000 }), contentType: 'application/json' })
})
