import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel, createFile, setEditorText, saveCurrentFile, readSavedFile } from './helpers'
async function settings (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await expect(page.locator('[data-id=aiReviewModeToggle]')).toBeVisible()
}
async function run (page: Page, script: string) {
  const input = page.locator('#terminalCliInput'); await input.fill(script); await input.press('Enter')
}
test.beforeEach(async ({ page }) => { await blockCompilerSources(page); await gotoHome(page) })

test('QA209 Review rejects staged Git metadata changes and restores ordinary unstage after leaving', async ({ page }) => {
  await createFile(page, 'qa209.txt'); await setEditorText(page, 'reviewed bytes'); await saveCurrentFile(page, 'qa209.txt', 'reviewed bytes')
  await ensureSidePanel(page, 'gitPanel', '[data-id=gitPanel]')
  const init = page.locator('[data-id=gitInit]'); if (await init.isVisible()) await init.click()
  await page.locator('[data-id=gitStageAll]').click()
  await expect(page.locator('[data-id=gitUnstageAll]')).toBeVisible()
  const index = () => page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const ws = (document.querySelector('[data-id=workspacesSelect]') as HTMLSelectElement).value
    return fs.readFileSync(`.workspaces/${ws}/.git/index`).toString('base64')
  })
  const before = await index()
  await settings(page); await page.locator('[data-id=aiReviewModeToggle]').check()
  await expect(page.locator('[data-id=aiReviewModeSessionNotice]')).toContainText('Reloading closes Review mode')
  await page.locator('[data-id=gitUnstageAll]').click()
  await expect(page.locator('[data-id=gitStatus]')).toContainText('Review mode')
  expect(await index()).toBe(before)
  await page.locator('[data-id=gitCommitMessage]').fill('must not commit in Review')
  await page.locator('[data-id=gitCommit]').click()
  await expect(page.locator('[data-id=gitStatus]')).toContainText('Review mode')
  await expect(page.locator('[data-id=gitLogEntry]')).toHaveCount(0)
  expect(await index()).toBe(before); expect(await readSavedFile(page, 'qa209.txt')).toBe('reviewed bytes')
  await page.locator('[data-id=aiReviewModeToggle]').click()
  await expect(page.locator('[data-id=aiReviewModeToggle]')).not.toBeChecked()
  await page.locator('[data-id=gitUnstageAll]').click()
  await expect(page.locator('[data-id=gitUnstageAll]')).toHaveCount(0)
  expect(await index()).not.toBe(before)
})

test('QA209 Ollama settings reject remote and IPv6 endpoints without persisting or contacting them', async ({ page }) => {
  const requests: string[] = []
  await page.route('https://qa209-invalid.example/**', route => { requests.push(route.request().url()); return route.abort() })
  await page.locator('[data-id=aiModelVendorSelect]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^Ollama/ }).click()
  for (const endpoint of ['https://qa209-invalid.example/v1', 'http://[::1]:11434/v1']) {
    await page.locator('[data-id=aiBaseUrlInput]').fill(endpoint)
    await expect(page.locator('[data-id=aiBaseUrlInput]')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.locator('[data-id=aiRefreshModels]')).toBeDisabled()
    expect(await page.evaluate(() => localStorage.getItem('tronide.ai.baseUrl.Ollama'))).not.toBe(endpoint)
  }
  expect(requests).toEqual([])
  await page.locator('[data-id=aiBaseUrlInput]').fill('http://127.0.0.1:11434/v1')
  await expect(page.locator('[data-id=aiBaseUrlInput]')).toHaveAttribute('aria-invalid', 'false')
  await expect(page.locator('[data-id=aiRefreshModels]')).toBeEnabled()
})

test('QA209 trusted script provider bridge blocks writes in Review but retains reads', async ({ page }) => {
  await settings(page); await page.locator('[data-id=aiReviewModeToggle]').check()
  await run(page, '(async()=>{try{await remix.call(\'web3Provider\',\'sendAsync\',{jsonrpc:\'2.0\',id:209,method:\'eth_sendTransaction\',params:[]});console.log(\'QA209_WRITE_UNEXPECTED\')}catch(e){console.log(\'QA209_WRITE_BLOCKED\',e.message)}})()')
  await expect(page.locator('#journal')).toContainText('QA209_WRITE_BLOCKED')
  await expect(page.locator('#journal')).toContainText('Provider writes are blocked in Review mode')
  await run(page, '(async()=>{try{const r=await remix.call(\'web3Provider\',\'sendAsync\',{jsonrpc:\'2.0\',id:210,method:\'net_version\',params:[]});console.log(\'QA209_READ_OK\',JSON.stringify(r))}catch(e){console.log(\'QA209_READ_FAILED\',e.message)}})()')
  await expect(page.locator('#journal')).toContainText('QA209_READ_OK')
})

test('QA209 local plugin registration explains IPv6 rejection before any connection', async ({ page }) => {
  await ensureSidePanel(page, 'pluginManager', '[data-id=pluginManagerComponentPluginSearchButton]')
  await page.locator('[data-id=pluginManagerComponentPluginSearchButton]').click()
  await page.locator('[data-id=localPluginName]').fill('qa209IPv6')
  await page.locator('[data-id=localPluginUrl]').fill('https://[::1]:39117')
  await page.locator('#modal-footer-ok').click()
  await expect(page.getByRole('alert').filter({ hasText: 'IPv6 local plugin URLs are not supported' })).toBeVisible()
  await expect(page.locator('#plugin-qa209IPv6')).toHaveCount(0)
})

for (const leaveReview of [false, true]) {
  test(`QA209 pending inline output cannot cross a Review transition, leaving=${leaveReview}`, async ({ page }) => {
    const gateway = 'https://qa-ai.example'
    let release = () => {}; let requested = false; let delivered = false
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(gateway + '/v1/messages', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } })
      requested = true; await held
      await route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'uint256 REVIEW_STALE = 42;' }], stop_reason: 'end_turn' }) })
      delivered = true
    })
    await settings(page)
    await page.locator('[data-id=aiBaseUrlInput]').fill(gateway)
    await page.locator('[data-id=aiApiKeyInput]').fill('qa-synthetic-not-a-credential')
    await page.locator('[data-id=aiWorkspaceActionsToggle]').uncheck()
    await page.locator('[data-id=aiStreamingToggle]').uncheck()
    await createFile(page, 'review-inline.sol')
    const source = 'pragma solidity ^0.8.0;\ncontract ReviewInline {\n // add a variable\n}'
    await setEditorText(page, source); await saveCurrentFile(page, 'review-inline.sol', source)
    await page.evaluate(() => {
      const editor = (document.getElementById('input') as any).editor
      editor.moveCursorTo(2, 5)
      editor.commands.exec('aiInlineRequest', editor)
    })
    try {
      await expect.poll(() => requested).toBe(true)
      await page.locator('[data-id=aiReviewModeToggle]').check()
      await expect(page.locator('[data-id=aiReviewModeStatus]')).toContainText('Enabled:')
      if (leaveReview) {
        await page.locator('[data-id=aiReviewModeToggle]').click()
        await expect(page.locator('[data-id=aiReviewModeStatus]')).toContainText('Disabled:')
      }
      release()
      await expect.poll(() => delivered).toBe(true)
      await expect(page.locator('[data-shared=tooltipPopup]').filter({ hasText: 'Your edits were kept' })).toBeVisible()
      expect(await page.evaluate(() => (document.getElementById('input') as any).editor.getValue())).toBe(source)
      expect(await readSavedFile(page, 'review-inline.sol')).toBe(source)
    } finally { release() }
  })
}

test('QA209 Review upload names the refusal and reload follows its disclosed session-only policy', async ({ page }) => {
  await settings(page); await page.locator('[data-id=aiReviewModeToggle]').check()
  await expect(page.locator('[data-id=aiReviewModeSessionNotice]')).toContainText('Reloading closes Review mode')
  await ensureSidePanel(page, 'filePanel', '[data-id=workspacesSelect]')
  await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'Blocked209.txt', mimeType: 'text/plain', buffer: Buffer.from('must not save') })
  await expect(page.locator('.modal:visible')).toContainText(/Review mode/i)
  expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('.workspaces/default_workspace/Blocked209.txt'))).toBe(false)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id=landingHeroTitle]')).toBeVisible({ timeout: 30000 })
  await settings(page); await expect(page.locator('[data-id=aiReviewModeToggle]')).not.toBeChecked()
  await ensureSidePanel(page, 'filePanel', '[data-id=workspacesSelect]')
  await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'Blocked209.txt', mimeType: 'text/plain', buffer: Buffer.from('normal upload after reload') })
  await expect.poll(() => readSavedFile(page, 'Blocked209.txt')).toBe('normal upload after reload')
})
