import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { webcrypto } from 'node:crypto'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import cases from './fixtures/qa298-env-credentials.json'

const workspace = 'qa298-regression'
const marker = 'QaLiteral2026'
const phrase = 'qa298-disposable-backup-phrase'
const sensitive = cases.filter(c => c.kind !== 'public-control')
const publicFiles = cases.filter(c => c.kind === 'public-control')
const el = (page: Page, id: string) => page.locator(`[data-id="${id}"]`)

async function setup (page: Page, files = cases) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(({ workspace, files }) => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/' + workspace
    if (fs.existsSync(root)) throw new Error('Refuse to replace an existing workspace')
    fs.mkdirSync(root)
    for (const file of files) fs.writeFileSync(root + '/' + file.path, file.content, 'utf8')
  }, { workspace, files })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(el(page, 'filePanelFileExplorerTree')).toBeVisible({ timeout: 30000 })
  await page.locator('#workspacesSelect').selectOption(workspace)
}

async function decrypt (envelope: any) {
  const material = await webcrypto.subtle.importKey('raw', Buffer.from(phrase), 'PBKDF2', false, ['deriveKey'])
  const key = await webcrypto.subtle.deriveKey({ name: 'PBKDF2', salt: Buffer.from(envelope.salt, 'base64'), iterations: envelope.iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const plain = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(envelope.iv, 'base64') }, key, Buffer.from(envelope.ciphertext, 'base64'))
  return JSON.parse(Buffer.from(plain).toString())
}

for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA298 ${kind} export excludes each password, preserves public bytes and original files`, async ({ page }, info) => {
    await setup(page)
    let bundle: any
    let notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      await el(page, 'encryptedSyncPassphrase').fill(phrase)
      await el(page, 'encryptedSyncUnlock').click()
      await expect(el(page, 'encryptedSyncStatus')).toContainText('Unlocked for this tab')
      const download = page.waitForEvent('download')
      await el(page, 'encryptedSyncDirectDownload').click()
      const outbox = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
      expect(outbox).toHaveLength(1)
      bundle = await decrypt(outbox[0].envelope)
      notice = el(page, 'encryptedSyncCard')
    } else {
      await page.locator('.homeIcon[role="button"]').click()
      const toggle = el(page, 'landingAdvancedToolsToggle')
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const download = page.waitForEvent('download')
      await el(page, kind === 'project' ? 'landingProjectBundleExport' : 'landingWorkspaceBundleExport').click()
      if (kind === 'project') {
        await expect(el(page, 'landingProjectBundleExportOptions')).toBeVisible()
        await page.locator('#modal-footer-ok').click()
      }
      bundle = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
      notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    expect(kind === 'project' ? bundle.source.files : bundle.files).toEqual(Object.fromEntries(publicFiles.map(c => [c.path, c.content])))
    expect(JSON.stringify(bundle)).not.toContain(marker)
    for (const file of sensitive) await expect(notice).toContainText(file.path)
    for (const file of publicFiles) await expect(notice).not.toContainText(file.path)
    await expect(notice).not.toContainText(marker)
    for (const file of cases) expect(await readSavedFile(page, file.path)).toBe(file.content)
    await info.attach('export-result', { body: JSON.stringify(bundle), contentType: 'application/json' })
  })
}

const toolResults = (requests: any[]) => requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => {
  const data = JSON.parse(m.content)
  return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data
}))

for (const [index, files] of [sensitive.slice(0, 6), sensitive.slice(6)].entries()) {
  test(`QA298 AI blocks password values before any outbound request (batch ${index + 1})`, async ({ page }, info) => {
    await setup(page, files)
    const requests = await configureConsentAI(page, files.map(c => ({ name: 'read_file', input: { path: c.path } })), false)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
    expect(JSON.stringify(requests)).not.toContain(marker)
    const results = toolResults(requests)
    expect(results.length).toBeGreaterThanOrEqual(files.length)
    expect(results.every(r => r.ok === false)).toBe(true)
    await expect(el(page, 'ai-tool-approval-body')).toHaveCount(0)
    await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}

test('QA298 AI reads variable references, secret selectors and public metadata directly', async ({ page }, info) => {
  await setup(page, publicFiles)
  const requests = await configureConsentAI(page, publicFiles.map(c => ({ name: 'read_file', input: { path: c.path } })), false)
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  await expect(el(page, 'ai-tool-approval-body')).toHaveCount(0)
  const results = toolResults(requests).filter(r => r.ok).map(r => JSON.parse(r.summary))
  for (const file of publicFiles) expect(results).toContainEqual({ path: file.path, content: file.content })
  await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})

test('QA298 AI retains confirmation for environment fallback expressions; rejection sends no value', async ({ page }, info) => {
  const files = [{ id: 'fallback', kind: 'review', path: 'fallback.yaml', content: 'env:\n  - name: DB_PASS\n    value: "${DB_PASS:-' + marker + '}"' }]
  await setup(page, files)
  const requests = await configureConsentAI(page, [{ name: 'read_file', input: { path: files[0].path } }], false)
  const modal = page.locator('.ant-modal-confirm:visible').filter({ has: el(page, 'ai-tool-approval-body') })
  await expect(modal).toBeVisible()
  expect(JSON.stringify(requests)).not.toContain(marker)
  await modal.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE')
  expect(JSON.stringify(requests)).not.toContain(marker)
  expect(toolResults(requests).every(r => r.ok === false)).toBe(true)
  await info.attach('synthetic-model-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
})
