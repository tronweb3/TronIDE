import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { webcrypto } from 'node:crypto'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import cases from './fixtures/qa294297298-returned.json'

const workspace = 'qa-returned-294297298'
const marker = 'QaLiteral2026'
const phrase = 'qa-returned-synthetic-phrase'
const el = (page: Page, id: string) => page.locator(`[data-id="${id}"]`)
async function setup (page: Page, files = cases) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  await page.evaluate(({ workspace, files }) => {
    const fs = (window as any).remixFileSystem; const root = '/.workspaces/' + workspace
    if (fs.existsSync(root)) throw new Error('Refuse to overwrite an existing workspace')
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
  return JSON.parse(Buffer.from(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(envelope.iv, 'base64') }, key, Buffer.from(envelope.ciphertext, 'base64'))).toString())
}
for (const kind of ['portable', 'project', 'encrypted']) {
  test(`QA294/298 returned: ${kind} export preserves public files and reports credentials`, async ({ page }, info) => {
    await setup(page)
    let bundle: any; let notice
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView'); await expandRunModule(page, 'encryptedSyncCard')
      await el(page, 'encryptedSyncPassphrase').fill(phrase); await el(page, 'encryptedSyncUnlock').click()
      await expect(el(page, 'encryptedSyncStatus')).toContainText('Unlocked for this tab')
      const download = page.waitForEvent('download'); await el(page, 'encryptedSyncDirectDownload').click()
      const outbox = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
      bundle = await decrypt(outbox[0].envelope); notice = el(page, 'encryptedSyncCard')
    } else {
      await page.locator('.homeIcon[role="button"]').click()
      if (await el(page, 'landingAdvancedToolsToggle').getAttribute('aria-expanded') === 'false') await el(page, 'landingAdvancedToolsToggle').click()
      const download = page.waitForEvent('download')
      await el(page, kind === 'project' ? 'landingProjectBundleExport' : 'landingWorkspaceBundleExport').click()
      if (kind === 'project') { await expect(el(page, 'landingProjectBundleExportOptions')).toBeVisible(); await page.locator('#modal-footer-ok').click() }
      bundle = JSON.parse(await readFile((await (await download).path())!, 'utf8')); notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    const files = kind === 'project' ? bundle.source.files : bundle.files
    const included = cases.filter(c => c.expected !== 'block')
    expect(files).toEqual(Object.fromEntries(included.map(c => [c.path, c.content])))
    for (const c of cases) {
      if (c.expected === 'allow') await expect(notice).not.toContainText(c.path)
      else await expect(notice).toContainText(c.path)
      expect(await readSavedFile(page, c.path)).toBe(c.content)
    }
    await info.attach('verified-export', { body: JSON.stringify({ files, notice: await notice.innerText() }), contentType: 'application/json' })
  })
}
const results = (requests: any[]) => requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => {
  const data = JSON.parse(m.content); return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data
}))
const aiBatches = [
  ['294 public labels and flags stay readable', cases.filter(c => c.ticket === '294')],
  ['298 suffixed passwords are blocked or reviewed', cases.filter(c => c.ticket === '298' && (c.id.endsWith('-bare') || ['suffix-option', 'suffix-env'].includes(c.id)))],
  ['original fixed cases and references control', cases.filter(c => c.ticket === 'control')]
] as const
for (const [name, files] of aiBatches) {
  test('QA294/298 returned AI: ' + name, async ({ page }, info) => {
    await setup(page, files)
    const requests = await configureConsentAI(page, files.map(c => ({ name: 'read_file', input: { path: c.path } })), false)
    for (const c of files.filter(c => c.expected === 'review')) {
      const approval = page.locator('.ant-modal-confirm:visible').filter({ has: el(page, 'ai-tool-approval-body') }).filter({ hasText: 'File: ' + c.path })
      await expect(approval).toBeVisible({ timeout: 60000 })
      expect(JSON.stringify(requests)).not.toContain(marker)
      await approval.getByRole('button', { name: 'Reject', exact: true }).click()
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE', { timeout: 60000 })
    await expect(el(page, 'ai-tool-approval-body')).toHaveCount(0)
    const outputs = results(requests)
    expect(outputs.length).toBeGreaterThanOrEqual(files.length)
    for (const c of files) {
      const expected = c.expected
      if (expected === 'allow') expect(outputs.filter(o => o.ok).map(o => JSON.parse(o.summary))).toContainEqual({ path: c.path, content: c.content })
      else expect(outputs.filter(o => o.ok).map(o => JSON.parse(o.summary).path)).not.toContain(c.path)
    }
    expect(JSON.stringify(requests)).not.toContain(marker)
    await info.attach('synthetic-outbound-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}
for (const operation of ['Create', 'Rename']) for (const returnFocus of ['Tab', 'click']) {
  test(`QA297 returned: ${operation}, cancel focus then ${returnFocus} back to input confirms once`, async ({ page }, info) => {
    await setup(page, [])
    await el(page, 'workspace' + operation).click()
    const dialog = page.locator('[role="dialog"]:visible')
    const input = page.locator('#workspace' + operation + 'Name')
    if (operation === 'Create') await page.locator('#wsTemplateSelect').selectOption('empty')
    await input.fill('qa-returned-target'); await input.focus()
    const sequence: any[] = []
    const focus = () => page.evaluate(() => ({ tag: document.activeElement?.tagName, id: document.activeElement?.id, className: document.activeElement?.className }))
    for (let i = 0; i < 8 && !(await dialog.locator('.modal-cancel').evaluate(e => e === document.activeElement)); i++) { await page.keyboard.press('Tab'); sequence.push(await focus()) }
    await expect(dialog.locator('.modal-cancel')).toBeFocused()
    await expect(dialog.locator('.modal-cancel')).toHaveClass(/btn-dark/)
    if (returnFocus === 'click') await input.click()
    else for (let i = 0; i < 8 && !(await input.evaluate(e => e === document.activeElement)); i++) { await page.keyboard.press('Tab'); sequence.push(await focus()) }
    await expect(input).toBeFocused()
    await expect(dialog.locator('.modal-ok')).toHaveClass(/btn-dark/)
    await expect(dialog.locator('.modal-cancel')).toHaveClass(/btn-light/)
    await info.attach('focus-sequence', { body: JSON.stringify(sequence), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath('confirm-highlight-input-focus.png') })
    await input.press('Enter'); await expect(dialog).toHaveCount(0)
    await expect(page.locator('#workspacesSelect')).toHaveValue('qa-returned-target')
    await expect(page.locator('#workspacesSelect option[value="qa-returned-target"]')).toHaveCount(1)
  })
}
