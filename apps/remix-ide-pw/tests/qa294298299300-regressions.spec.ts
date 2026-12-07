/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page, Locator, Route } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { webcrypto } from 'node:crypto'
import { gotoHome, ensureFilePanel, ensureSidePanel, expandRunModule, blockCompilerSources, readSavedFile, seedGithubBffSession } from './helpers'
import { configureConsentAI } from './fixtures/qa197220-consent'
import cases from './fixtures/qa294298299300.json'
import returned from './fixtures/qa302303-returned-nov19.json'

// These are synthetic QA values. Each Playwright context owns its own storage;
// only transport/session fixtures are mocked, never production policy or UI.
const workspace = 'qa-regressions-294298299300'
const marker = 'QaLiteral2026'
const privateMarkers = [marker, 'qaReviewFixture2026', 'a1274200-0119-4aba-8cec-000000000304']
const phrase = 'qa-returned-synthetic-phrase'
const el = (page: Page, id: string) => page.locator(`[data-id="${id}"]`)
type SourceFile = { path: string, content: string }
const suites = [{ label: 'QA294/298/300', samples: cases }, { label: 'QA302/303', samples: returned }]

test.setTimeout(90_000)

async function setup (page: Page, files: SourceFile[] = cases) {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
  await page.evaluate(({ workspace, files }) => {
    const fs = (window as any).remixFileSystem
    const root = '/.workspaces/' + workspace
    if (fs.existsSync(root)) throw new Error('Refuse to overwrite an existing workspace')
    fs.mkdirSync(root)
    for (const file of files) {
      const parts = file.path.split('/')
      if (parts.some(name => !name || name === '.' || name === '..')) throw new Error('Invalid fixture path')
      let dir = root
      for (const part of parts.slice(0, -1)) {
        dir += '/' + part
        if (!fs.existsSync(dir)) fs.mkdirSync(dir)
      }
      fs.writeFileSync(root + '/' + file.path, file.content, 'utf8')
    }
  }, { workspace, files })
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(el(page, 'filePanelFileExplorerTree')).toBeVisible({ timeout: 30_000 })
  const selector = page.locator('#workspacesSelect')
  await selector.selectOption(workspace)
  // A native select change precedes async hydration and the FileExplorer's
  // React props/provider update. Upload tests begin after that transition;
  // otherwise the menu can still bind the previous workspace's root path.
  await expect(selector).toHaveValue(workspace)
  await expect(selector).toHaveAttribute('aria-busy', 'false')
  await expect(selector).toBeEnabled()
  // Nested fixture files can be inside a collapsed folder. Verify its visible
  // root entry, then read the exact nested path from the selected workspace.
  await expect(el(page, 'treeViewLitreeViewItem' + files[0].path.split('/')[0])).toBeVisible()
  await expect.poll(() => readSavedFile(page, files[0].path)).toBe(files[0].content)
}

async function decrypt (envelope: any) {
  const material = await webcrypto.subtle.importKey('raw', Buffer.from(phrase), 'PBKDF2', false, ['deriveKey'])
  const key = await webcrypto.subtle.deriveKey({ name: 'PBKDF2', salt: Buffer.from(envelope.salt, 'base64'), iterations: envelope.iterations, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])
  const clear = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(envelope.iv, 'base64') }, key, Buffer.from(envelope.ciphertext, 'base64'))
  return JSON.parse(Buffer.from(clear).toString())
}

const exportBatches = suites.flatMap(suite => ['portable', 'project', 'encrypted'].map(kind => ({ ...suite, kind })))
for (const { label, samples, kind } of exportBatches) {
  test(`@gate ${label} ${kind} export preserves public files and reports only sensitive files`, async ({ page }, info) => {
    await setup(page, samples)
    let bundle: any
    let notice: Locator
    if (kind === 'encrypted') {
      await ensureSidePanel(page, 'udapp', '#runTabView')
      await expandRunModule(page, 'encryptedSyncCard')
      await el(page, 'encryptedSyncPassphrase').fill(phrase)
      await el(page, 'encryptedSyncUnlock').click()
      await expect(el(page, 'encryptedSyncStatus')).toContainText('Unlocked for this tab')
      const download = page.waitForEvent('download')
      await el(page, 'encryptedSyncDirectDownload').click()
      const outbox = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
      // Inspect the actual downloaded ciphertext after decrypting it; a status
      // message or encrypted string cannot prove which files were retained.
      bundle = await decrypt(outbox[0].envelope)
      notice = el(page, 'encryptedSyncCard')
    } else {
      await page.locator('.homeIcon[role="button"]').click()
      if (await el(page, 'landingAdvancedToolsToggle').getAttribute('aria-expanded') === 'false') await el(page, 'landingAdvancedToolsToggle').click()
      const download = page.waitForEvent('download')
      await el(page, kind === 'project' ? 'landingProjectBundleExport' : 'landingWorkspaceBundleExport').click()
      if (kind === 'project') {
        await expect(el(page, 'landingProjectBundleExportOptions')).toBeVisible()
        await page.locator('#modal-footer-ok').click()
      }
      bundle = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
      notice = page.locator('[data-shared="tooltipPopup"]').last()
    }
    const files = kind === 'project' ? bundle.source.files : bundle.files
    // Existing export policy retains review-level shell scripts with a warning;
    // literal credential assignments are excluded. Public/reference files stay.
    expect(files).toEqual(Object.fromEntries(samples.filter(c => c.expected !== 'block').map(c => [c.path, c.content])))
    for (const c of samples) {
      // A nested excluded client/package.json is not a warning for the public root package.json.
      const path = c.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const mention = new RegExp(`(?:^|\\s)${path}(?=[:\\s]|$)`)
      if (c.expected === 'allow') await expect(notice).not.toContainText(mention)
      else await expect(notice).toContainText(mention)
      expect(await readSavedFile(page, c.path), `export must preserve original ${c.path}`).toBe(c.content)
    }
    for (const value of privateMarkers) await expect(notice).not.toContainText(value)
    await info.attach('export-policy-evidence', { body: JSON.stringify({ files, notice: await notice.innerText() }), contentType: 'application/json' })
  })
}

function toolOutputs (requests: any[]) {
  return requests.flatMap(r => (r.messages || []).filter((m: any) => m.role === 'tool').map((m: any) => {
    const data = JSON.parse(m.content)
    return data?.boundary?.type === 'tronide_untrusted_tool_output' ? data.result : data
  }))
}

const aiBatches: [string, string, typeof cases][] = []
for (const { label, samples } of suites) {
  for (const group of new Set(samples.map(c => c.batch || c.ticket))) {
    const selected = samples.filter(c => (c.batch || c.ticket) === group)
    // The real executor caps a run at 12 model rounds. Six file reads leave room
    // for the completion round and approval processing without truncating cases.
    for (let i = 0; i < selected.length; i += 6) aiBatches.push([label, group + ' batch ' + (1 + i / 6), selected.slice(i, i + 6)])
  }
}

for (const [label, name, files] of aiBatches) {
  test(`@gate ${label} AI workspace reads: ${name}`, async ({ page }, info) => {
    await setup(page, files)
    const requests = await configureConsentAI(page, files.map(c => ({ name: 'read_file', input: { path: c.path } })), false)
    for (const c of files.filter(c => c.expected === 'review')) {
      const approval = page.locator('.ant-modal-confirm:visible')
        .filter({ has: el(page, 'ai-tool-approval-body') }).filter({ hasText: 'File: ' + c.path })
      await expect(approval).toBeVisible({ timeout: 60_000 })
      for (const privateValue of privateMarkers) {
        expect(JSON.stringify(requests), `no literal before approval for ${c.path}`).not.toContain(privateValue)
      }
      await approval.getByRole('button', { name: 'Reject', exact: true }).click()
    }
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-RETURNED-DONE', { timeout: 60_000 })
    await expect(el(page, 'ai-tool-approval-body')).toHaveCount(0)
    const outputs = toolOutputs(requests)
    const successfulReads = outputs.filter(o => o.ok).map(o => JSON.parse(o.summary))
    // Use the final request, where every attempted read has exactly one tool
    // result, instead of double-counting accumulated history across requests.
    const finalOutputs = toolOutputs(requests.slice(-1))
    expect(finalOutputs).toHaveLength(files.length)
    expect(finalOutputs.filter(o => !o.ok)).toHaveLength(files.filter(c => c.expected !== 'allow').length)
    for (const c of files) {
      if (c.expected === 'allow') expect(successfulReads).toContainEqual({ path: c.path, content: c.content })
      else expect(successfulReads.map(o => o.path)).not.toContain(c.path)
      expect(await readSavedFile(page, c.path)).toBe(c.content)
    }
    for (const privateValue of privateMarkers) {
      expect(JSON.stringify(requests), 'blocked and rejected literals must never reach the synthetic model').not.toContain(privateValue)
    }
    await info.attach('synthetic-outbound-requests', { body: JSON.stringify(requests), contentType: 'application/json' })
  })
}

async function tabTo (page: Page, target: Locator, maxTabs = 10) {
  for (let i = 0; i < maxTabs && !(await target.evaluate(e => e === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(target).toBeFocused()
}

async function chooseLegacyCancelWithKeyboard (page: Page, dialog: Locator) {
  await dialog.locator('#modal-body-id').click({ position: { x: 5, y: 5 } })
  await tabTo(page, dialog.locator('#modal-footer-ok'))
  await page.keyboard.press('ArrowRight')
  await expect(dialog.locator('#modal-footer-cancel')).toHaveClass(/btn-dark/)
  await expect(dialog.locator('#modal-footer-cancel')).toBeFocused()
  await page.keyboard.press('Enter')
}

test('@gate QA299 legacy signing Cancel selection and Enter never advance to signature confirmation', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#remixRunSignMsg').click()
  const dialog = page.getByRole('dialog', { name: 'Sign a message', exact: true })
  await dialog.getByRole('textbox').fill('QA299 synthetic message; do not sign')
  await chooseLegacyCancelWithKeyboard(page, dialog)
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Confirm message signature', exact: true })).toHaveCount(0)
})

test('@gate QA299 legacy batch-import Cancel preserves files and releases the import for a retry', async ({ page }) => {
  const id = 'dd112233445566778899aabbccddeeff0'
  const root = 'gist-' + id + '/'
  let revision = 'original'
  await blockCompilerSources(page)
  await page.route('https://api.github.com/gists/' + id, route => route.fulfill({
    json: { files: { 'A.txt': { content: revision + ' A', truncated: false }, 'B.txt': { content: revision + ' B', truncated: false } } }
  }))
  await gotoHome(page)
  await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
  await expect.poll(() => readSavedFile(page, root + 'A.txt')).toBe('original A')
  await expect.poll(() => readSavedFile(page, root + 'B.txt')).toBe('original B')
  revision = 'replacement'
  await gotoHome(page)
  await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
  const dialog = page.getByRole('dialog').filter({ hasText: 'Replace existing files' })
  await expect(dialog).toBeVisible()
  await chooseLegacyCancelWithKeyboard(page, dialog)
  await expect(dialog).toHaveCount(0)
  expect(await readSavedFile(page, root + 'A.txt')).toBe('original A')
  expect(await readSavedFile(page, root + 'B.txt')).toBe('original B')
  // Retry without reloading the application to detect an unsettled promise/lock.
  await page.goto('/#', { waitUntil: 'domcontentloaded' })
  await page.goto('/#gist=' + id, { waitUntil: 'domcontentloaded' })
  await expect(dialog).toBeVisible()
  await dialog.locator('#modal-footer-ok').click()
  await expect.poll(() => readSavedFile(page, root + 'A.txt')).toBe('replacement A')
  await expect.poll(() => readSavedFile(page, root + 'B.txt')).toBe('replacement B')
})

for (const action of ['Close dialog', 'Cancel', 'Escape']) {
  test(`@gate QA299 overwrite ${action} skips the first file and continues the upload queue`, async ({ page }) => {
    await setup(page, [{ path: 'first.txt', content: 'FIRST_ORIGINAL' }, { path: 'second.txt', content: 'SECOND_ORIGINAL' }])
    await el(page, 'fileExplorerFileUpload').setInputFiles([
      { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('FIRST_REPLACEMENT') },
      { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('SECOND_REPLACEMENT') }
    ])
    const dialog = page.getByRole('dialog', { name: 'Confirm overwrite', exact: true })
    await expect(dialog).toContainText('first.txt')
    if (action === 'Escape') await page.keyboard.press('Escape')
    else await dialog.getByRole('button', { name: action, exact: true }).click()
    await expect(dialog).toContainText('second.txt')
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => readSavedFile(page, 'second.txt')).toBe('SECOND_REPLACEMENT')
    expect(await readSavedFile(page, 'first.txt')).toBe('FIRST_ORIGINAL')
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#workspacesSelect')).toHaveValue(workspace)
    expect(await readSavedFile(page, 'first.txt')).toBe('FIRST_ORIGINAL')
    expect(await readSavedFile(page, 'second.txt')).toBe('SECOND_REPLACEMENT')
  })
}

test('@gate QA299 Gist preview summary Enter toggles details without publishing or dismissing confirmation', async ({ page }, info) => {
  const id = 'ee112233445566778899aabbccddeeff0'
  const writes: { method: string, body: string }[] = []
  const mockGists = async (route: Route) => {
    const request = route.request()
    const headers = {
      'access-control-allow-origin': request.headers().origin || '*',
      'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*'
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (['POST', 'PATCH'].includes(request.method())) {
      writes.push({ method: request.method(), body: request.postData() || '' })
      return route.fulfill({ status: 201, headers, json: { id, html_url: 'https://gist.github.com/' + id } })
    }
    return route.fulfill({ status: 404, headers, json: { message: 'Synthetic Gist not found' } })
  }
  // Both BFF and direct GitHub endpoints are intercepted before the app starts.
  // Even a regression that activates OK on Enter cannot publish a real Gist.
  await page.route('**/api/gists**', mockGists)
  await page.route('https://api.github.com/gists**', mockGists)
  await setup(page, [{ path: 'sample.sol', content: 'pragma solidity ^0.8.0; contract QA299Preview {}' }])
  await page.locator('.homeIcon[role="button"]').click()
  await seedGithubBffSession(page)
  await ensureFilePanel(page)
  const publish = el(page, 'fileExplorerNewFilepublishToGist')
  await publish.click()
  const dialog = page.locator('[data-id$="ModalDialogContainer-react"]:visible').filter({ has: el(page, 'gistPayloadConfirmation') })
  await expect(dialog).toBeVisible()
  const details = dialog.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Review exact GitHub API payload' }) })
  const summary = details.locator(':scope > summary')
  await expect(details).toHaveAttribute('open', '')
  await tabTo(page, summary)
  await page.keyboard.press('Enter')
  await expect(details).not.toHaveAttribute('open', '')
  await expect(dialog).toBeVisible()
  await expect(summary).toBeFocused()
  expect(writes).toEqual([])
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('open', '')
  await expect(dialog).toBeVisible()
  expect(writes).toEqual([])
  const preview = JSON.parse((await el(page, 'gistExactPayload').textContent())!)
  expect(preview.files).toEqual({ 'sample.sol': { content: 'pragma solidity ^0.8.0; contract QA299Preview {}' } })
  await dialog.locator('.modal-cancel').click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toEqual([])
  await publish.click()
  await expect(dialog).toBeVisible()
  await dialog.locator('.modal-ok').click()
  await expect.poll(() => writes.length).toBe(1)
  expect(writes).toEqual([{ method: 'POST', body: JSON.stringify(preview) }])
  await expect(page.locator('[data-id$="ModalDialogContainer-react"]:visible')).toContainText('https://gist.github.com/' + id)
  await info.attach('mock-gist-writes', { body: JSON.stringify(writes), contentType: 'application/json' })
})

test('@gate QA301 two Enter presses cannot overwrite the next uploaded file', async ({ page }) => {
  await setup(page, [{ path: 'first.txt', content: 'first original' }, { path: 'second.txt', content: 'second original' }])
  await el(page, 'fileExplorerFileUpload').setInputFiles([
    { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('first replacement') },
    { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('second replacement') }
  ])
  const dialog = page.getByRole('dialog', { name: 'Confirm overwrite', exact: true })
  await expect(dialog).toContainText('first.txt')
  await dialog.getByRole('button', { name: 'OK', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(dialog).toContainText('second.txt')
  expect(await readSavedFile(page, 'second.txt')).toBe('second original')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(await readSavedFile(page, 'first.txt')).toBe('first replacement')
  expect(await readSavedFile(page, 'second.txt')).toBe('second original')
})
