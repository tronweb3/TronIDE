import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureFilePanel, ensureSidePanel, blockCompilerSources, readSavedFile, expandRunModule, openAISettings } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import { decryptSyncPayload } from '../../../libs/remix-code-reader/src/services/tron-encrypted-sync.js'

const publicFiles = {
  'e/empty.sh': 'PASSWORD= npm start',
  'double.sh': 'PASSWORD="" npm start',
  'single.sh': "PASSWORD='' npm start",
  'api.sh': 'API_KEY= node app.js',
  'empty-secret.sh': 'SECRET= node a.js',
  'README.md': '`PASSWORD= npm start`',
  'workflow.yml': 'steps:\n  - run: |\n      PASSWORD= npm start\n  - run: "PASSWORD=\\"\\" npm start"',
  'package.json': JSON.stringify({ scripts: { start: 'PASSWORD= API_KEY="" npm start' } }),
  Makefile: 'all:\n\tPASSWORD= npm start',
  'Public.sol': 'pragma solidity ^0.8.0; contract Public {}'
}
const privateFiles = {
  'data.yml': 'PASSWORD= QaData286',
  'literal.sh': 'PASSWORD=QaLiteral286 npm start',
  '.env': 'PASSWORD= npm start',
  'secret.sh': 'SECRET= node a.js'
}
async function setup (page: Page, files: Record<string, string>) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(files => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/qa286-empty'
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
  await page.locator('#workspacesSelect').selectOption('qa286-empty')
}
const results = (requests: any[]) => requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => { try { const data = JSON.parse(m.content); return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data } catch { return { summary: m.content } } }))
test('QA286 empty assignments reach read_file without approval or byte changes @gate', async ({ page }, info) => {
  await setup(page, publicFiles)
  const requests = await configureConsentAI(page, Object.keys(publicFiles).map(path => ({ name: 'read_file', input: { path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  await expect(page.locator('[data-id="ai-tool-approval-body"]')).toHaveCount(0)
  for (const [path, content] of Object.entries(publicFiles)) {
    expect(results(requests).some(r => r.ok && r.summary.includes(JSON.stringify(content).slice(1, -1)))).toBe(true)
    expect(await readSavedFile(page, path)).toBe(content)
  }
  await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})
test('QA286 real literals and private paths still refuse AI reading @gate', async ({ page }, info) => {
  await setup(page, privateFiles)
  const requests = await configureConsentAI(page, Object.keys(privateFiles).map(path => ({ name: 'read_file', input: { path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  for (const value of ['QaData286', 'QaLiteral286', 'PASSWORD= npm start', 'SECRET= node a.js']) expect(JSON.stringify(requests)).not.toContain(value)
  await expect(page.locator('[data-id="ai-tool-approval-body"]')).toHaveCount(0)
  await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})
async function download (page: Page, action: () => Promise<unknown>) { const event = page.waitForEvent('download'); await action(); return JSON.parse(await readFile((await (await event).path())!, 'utf8')) }
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA286 ${kind} exports empty assignments and excludes only private files @gate`, async ({ page }) => {
    await setup(page, { ...publicFiles, ...privateFiles })
    let files, notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      const card = page.locator('[data-id="encryptedSyncCard"]'); const phrase = 'synthetic QA286 backup phrase'
      await card.locator('[data-id="encryptedSyncPassphrase"]').fill(phrase); await card.locator('[data-id="encryptedSyncUnlock"]').click()
      await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeEnabled(); await card.locator('[data-id="encryptedSyncQueue"]').click()
      await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
      const queue = await download(page, () => card.locator('[data-id="encryptedSyncDownload"]').click()); files = (await decryptSyncPayload(queue[0].envelope, { passphrase: phrase })).files; notice = card.locator('[data-id="encryptedSyncOmissions"]')
    } else {
      await page.locator('.homeIcon[role="button"]').click(); const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]'); if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const bundle = await download(page, async () => { await page.locator(kind === 'portable' ? '[data-id="landingWorkspaceBundleExport"]' : '[data-id="landingProjectBundleExport"]').click(); if (kind === 'project') await page.locator('#modal-footer-ok').click() })
      files = kind === 'portable' ? bundle.files : bundle.source.files; notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    expect(files).toEqual(publicFiles)
    for (const path of Object.keys(privateFiles)) await expect(notice).toContainText(path)
    for (const path of Object.keys(publicFiles)) await expect(notice).not.toContainText(path)
    for (const [path, content] of Object.entries({ ...publicFiles, ...privateFiles })) expect(await readSavedFile(page, path)).toBe(content)
  })
}
test('QA286 editable copy retains empty assignments without credential warnings @gate', async ({ page }) => {
  await setup(page, { ...publicFiles, ...privateFiles })
  await openAISettings(page); await page.locator('[data-id="aiReviewModeToggle"]').check()
  const confirmations: string[] = []; page.on('dialog', d => { if (d.type() === 'prompt') return d.accept('Qa286'); confirmations.push(d.message()); return d.accept() })
  await page.locator('[data-id="aiReviewWorkspaceCopy"]').click(); await expect(page.locator('#workspacesSelect')).toHaveValue(/^Qa286-copy-/)
  for (const [path, content] of Object.entries(publicFiles)) expect(await readSavedFile(page, path)).toBe(content)
  for (const path of Object.keys(privateFiles)) expect(await readSavedFile(page, path)).toBe('')
  expect(confirmations).toHaveLength(1)
  // The dialog also lists every copied public file after its warning section.
  const notes = confirmations[0].split('\n\n')[0]
  expect(notes).not.toContain('Included files to review:')
  for (const path of Object.keys(privateFiles)) expect(notes).toContain(path)
  for (const path of Object.keys(publicFiles)) expect(notes).not.toContain(path)
})
test('QA286 DApp inspection tracks empty to literal to empty command edits @gate', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'); await card.locator('[data-id="dappContractName"]').fill('Public'); await card.locator('[data-id="dappNetwork"]').selectOption('nile')
  await card.locator('[data-id="dappAbi"]').fill(JSON.stringify([{ type: 'function', name: 'value', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256', name: '' }] }]))
  page.on('dialog', d => d.accept()); await card.locator('[data-id="dappGenerate"]').click(); await expect(card.locator('[data-id="dappWorkbenchStatus"]')).toContainText('Generated 6 files')
  const original = await readSavedFile(page, 'tronide-dapp/app.js')
  for (const [kind, command] of [['allow', 'PASSWORD= npm start'], ['review', 'PASSWORD=QaLiteral286 npm start'], ['block', 'PASSWORD="QaLiteral286" npm start'], ['allow', 'PASSWORD="" npm start']]) {
    const source = original + '\nexecSync(' + JSON.stringify(command) + ');'
    await page.evaluate(content => (window as any).remixFileSystem.writeFileSync('/.workspaces/default_workspace/tronide-dapp/app.js', content, 'utf8'), source)
    await card.locator('[data-id="dappInspect"]').click()
    const status = card.locator('[data-id="dappWorkbenchStatus"]')
    if (kind === 'block') await expect(status).toContainText('Invalid DApp project')
    else if (kind === 'review') await expect(status).toContainText('Ambiguous credential-like expression: review this file before sharing.')
    else { await expect(status).toContainText('Project files checked: 6 files'); await expect(status).not.toContainText('Ambiguous credential-like expression') }
    expect(await readSavedFile(page, 'tronide-dapp/app.js')).toBe(source)
  }
})
