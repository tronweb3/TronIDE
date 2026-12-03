import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureSidePanel, useBuiltinCompiler, openAIAdvancedSettings } from './helpers'

test.setTimeout(120000)
const tasks = 'tronide.contractVerification.tasks.v1'
const packages = 'tronide.contractVerification.history'
const warning = '[data-id="contractVerificationHistoryWarning"]'
const address = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'

async function setup (page: Page, raw?: string, locale = 'en') {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await page.addInitScript(({ raw, tasks, packages, locale }) => {
    localStorage.setItem('tronide.locale', locale)
    if (!sessionStorage.getItem('qa232-history-seeded')) {
      sessionStorage.setItem('qa232-history-seeded', '1')
      if (raw !== undefined) {
        localStorage.setItem(tasks, raw)
        localStorage.setItem(packages, raw)
      }
    }
  }, { raw, tasks, packages, locale })
  await gotoHome(page)
}

async function panel (page: Page) {
  if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  }
  await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
}

async function compile (page: Page) {
  await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'HistoryProbe.sol', mimeType: 'text/plain', buffer: Buffer.from('pragma solidity ^0.8.0; contract HistoryProbe { function value() public pure returns(uint) { return 232; } }') })
  await page.locator('[data-id="treeViewLitreeViewItemHistoryProbe.sol"]').click()
  await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
  await useBuiltinCompiler(page)
  await page.locator('[data-id="compilerContainerCompileBtn"]').click()
  await expect(page.locator('[data-id="compiledContracts"]')).toContainText('HistoryProbe', { timeout: 30000 })
  await panel(page)
  await page.locator('[data-id="contractVerificationNetworkSelect"]').selectOption('nile')
  await page.locator('[data-id="contractVerificationAddressInput"]').fill(address)
}

async function stored (page: Page, key: string) {
  return page.evaluate(key => localStorage.getItem(key), key)
}

for (const raw of ['{broken', '{}', 'null']) {
  test(`QA232 I-2 @gate: an actual package export recovers both ${raw} histories without losing original bytes`, async ({ page }) => {
    await setup(page, raw)
    await compile(page)
    await expect(page.locator(warning)).toContainText('invalid data')
    const download = page.waitForEvent('download')
    await page.locator('[data-id="contractVerificationDownloadPackage"]').click()
    const file = await download
    const payload = JSON.parse(await readFile((await file.path())!, 'utf8'))
    expect(payload.contractName).toBe('HistoryProbe')
    expect(payload.standardJsonInput.sources['HistoryProbe.sol'].content).toContain('return 232')
    for (const key of [tasks, packages]) {
      expect(await stored(page, key + '.corrupt-backup')).toBe(raw)
      expect(JSON.parse((await stored(page, key))!)).toHaveLength(1)
    }
    await expect(page.locator(warning)).toHaveCount(0)
    if (raw === '{broken') {
      // Exercise the other actual history writer after recovery. Only the
      // read-only FullNode response is synthetic; no transaction is sent.
      await page.route('**/nile.trongrid.io/jsonrpc', async route => {
        const request = route.request().postDataJSON()
        expect(request.method).toBe('eth_getCode')
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result: '0x' }) })
      })
      await page.locator('[data-id="contractVerificationCheckStatus"]').click()
      await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveAttribute('data-status', 'failed')
      expect(JSON.parse((await stored(page, tasks))!)[0].found).toBe(false)
    }
    await page.reload({ waitUntil: 'domcontentloaded' })
    // Activation is persisted but its sidebar icon is restored asynchronously.
    // Do not treat its brief absence during boot as an inactive plugin.
    await expect(page.locator('#icon-panel div[plugin="contractVerification"]')).toHaveCount(1, { timeout: 30000 })
    await panel(page)
    await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveCount(1)
    await expect(page.locator(warning)).toHaveCount(0)
    for (const key of [tasks, packages]) expect(await stored(page, key + '.corrupt-backup')).toBe(raw)
  })
}

test('QA232 I-2 @gate: project hand-off marks corrupt verification history unavailable instead of exporting an empty success', async ({ page }) => {
  await setup(page, '{broken')
  await panel(page)
  await page.locator('.homeIcon[role="button"]').click()
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await page.locator('[data-id="landingProjectBundleExport"]').click()
  await page.locator('[data-id="landingProjectBundleIncludeVerification"]').check()
  const download = page.waitForEvent('download')
  await page.locator('#modal-footer-ok').click()
  const result = JSON.parse(await readFile((await (await download).path())!, 'utf8'))
  expect(result.manifest.missing).toContain('Verification index (not available)')
  expect(result.manifest.components.verification).toBeNull()
  expect(result.components.verification).toBeNull()
  expect(await stored(page, tasks)).toBe('{broken')
})

for (const locale of ['en', 'zh-CN']) {
  test(`QA232 I-2 @gate: ${locale} empty corrupt histories expose independent reset and honor cancel`, async ({ page }, info) => {
    await setup(page, '{broken', locale)
    await panel(page)
    await expect(page.locator(warning)).toContainText(locale === 'en' ? 'invalid data' : '无效数据')
    await page.locator(warning).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('corrupt-history.png') })
    for (const [key, button] of [[tasks, 'contractVerificationClearHistory'], [packages, 'contractVerificationClearPackageHistory']]) {
      if (key === packages) await page.locator('[data-id="contractVerificationPackageHistory"] summary').click()
      for (const accepted of [false, true]) {
        const dialog = page.waitForEvent('dialog')
        const click = page.locator(`[data-id="${button}"]`).click()
        const prompt = await dialog
        const message = prompt.message()
        if (accepted) await prompt.accept()
        else await prompt.dismiss()
        await click
        expect(message).toMatch(locale === 'en' ? /Clear/ : /清[空除]/)
        expect(await stored(page, key)).toBe(accepted ? null : '{broken')
      }
      if (key === tasks) await expect(page.locator(warning)).toBeVisible()
    }
    await expect(page.locator(warning)).toHaveCount(0)
  })
}

test('QA232 I-3 @gate: repeating the same export clears a recovered write warning, not another store failure', async ({ page }) => {
  await setup(page)
  await compile(page)
  const generate = page.locator('[data-id="contractVerificationGeneratePackage"]')
  await generate.click()
  await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveCount(1)
  await page.evaluate(({ tasks, packages }) => {
    const w = window as any
    w.qa232Failures = { write: true, read: false }
    const set = Storage.prototype.setItem; const get = Storage.prototype.getItem
    Storage.prototype.setItem = function (key, value) {
      if (key === packages && w.qa232Failures.write) throw new DOMException('Synthetic package quota', 'QuotaExceededError')
      return set.call(this, key, value)
    }
    Storage.prototype.getItem = function (key) {
      if (key === tasks && w.qa232Failures.read) throw new DOMException('Synthetic task read failure', 'SecurityError')
      return get.call(this, key)
    }
  }, { tasks, packages })
  await generate.click()
  await expect(page.locator(warning)).toBeVisible()
  await page.evaluate(() => { (window as any).qa232Failures.write = false })
  await generate.click()
  await expect(page.locator(warning)).toHaveCount(0)
  await page.evaluate(() => { (window as any).qa232Failures.read = true })
  await generate.click()
  await expect(page.locator(warning)).toBeVisible()
  expect(JSON.parse((await stored(page, packages))!)).toHaveLength(1)
  await page.evaluate(() => { (window as any).qa232Failures.read = false })
  await generate.click()
  await expect(page.locator(warning)).toHaveCount(0)
})

// Only the model transport is synthetic. Settings, tool availability, approval,
// plugin calls, localStorage and the visible verification panel are production.
async function askTools (page: Page, names: string[]) {
  const gateway = 'https://qa232-history.invalid/v1'
  const requests: any[] = []
  let probing = true
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  await page.route(gateway + '/**', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    if (!probing) requests.push(body)
    const name = probing ? (body.tool_choice?.type === 'function' ? 'tronide_capability_echo' : undefined) : names[requests.length - 1]
    const message = name ? { role: 'assistant', tool_calls: [{ id: 'history-' + requests.length, type: 'function', function: { name, arguments: probing ? JSON.stringify({ nonce: 'TRONIDE_SYNTHETIC_PROBE' }) : '{}' } }] } : { role: 'assistant', content: probing ? 'QA-CAPABILITY-OK' : 'QA232-HISTORY-DONE' }
    const finishReason = name ? 'tool_calls' : 'stop'
    const chunks = [{ choices: [{ index: 0, delta: message, finish_reason: finishReason }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }]
    return route.fulfill({ status: 200, headers, contentType: body.stream ? 'text/event-stream' : 'application/json', body: body.stream ? chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n' : JSON.stringify({ choices: [{ index: 0, message, finish_reason: finishReason }] }) })
  })
  await page.locator('[data-id="aiModelVendorSelect"]').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^OpenAI$/ }).click()
  await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-not-a-key')
  await openAIAdvancedSettings(page)
  // R1 clear is exercised with an explicitly checked provider, not falsely
  // labelled as default model capability or as a real paid-provider test.
  await page.locator('[data-id="aiCheckCapabilities"]').click()
  await expect(page.locator('[data-id="aiCapability-tools"]')).toHaveAttribute('data-status', 'supported')
  await expect(page.locator('[data-id="aiCapability-completion"]')).toHaveAttribute('data-status', 'supported')
  probing = false
  await page.locator('[data-id="aiContextSelect"] .ant-select').click()
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^None/ }).click()
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').check()
  await page.locator('[data-id="aiStreamingToggle"]').uncheck()
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await page.locator('.textarea-wrapper textarea').fill('Run the isolated verification history test.')
  await page.locator('[data-id="aiSendButton"]').click()
  return requests
}

test('QA232 I-2/II-5 @gate: AI reports corrupt history as failure, approved clear updates the open panel immediately', async ({ page }) => {
  await setup(page, '{broken')
  await panel(page)
  const requests = await askTools(page, ['list_verification_history', 'clear_verification_history', 'list_verification_history'])
  const modal = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'CLEAR verification task history' })
  await expect(modal).toBeVisible()
  expect(requests[0].tools.some((tool: any) => tool.function.name === 'clear_verification_history')).toBe(true)
  expect(JSON.stringify(requests[1].messages)).toContain('invalid data')
  expect(JSON.stringify(requests[1].messages)).not.toContain('No local on-chain verification tasks are recorded.')
  await modal.locator('.ant-btn-primary').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA232-HISTORY-DONE')
  expect(await stored(page, tasks)).toBeNull()
  await expect(page.locator('[data-id="contractVerificationTaskHistory"]')).toHaveCount(0)
  // Package corruption is independent and must not be hidden by task clear.
  await expect(page.locator(warning)).toBeVisible()
  expect(await stored(page, packages)).toBe('{broken')
  expect(JSON.stringify(requests.at(-1).messages)).toContain('No local on-chain verification tasks are recorded.')
})

test('QA232 II-5 @gate: AI clear failure retains live rows and reports failure; explicit retry clears them', async ({ page }) => {
  await setup(page)
  await compile(page)
  await page.locator('[data-id="contractVerificationGeneratePackage"]').click()
  await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveCount(1)
  const prior = await stored(page, tasks)
  await page.evaluate(tasks => {
    const w = window as any; w.qa232RemoveFailure = true
    const remove = Storage.prototype.removeItem
    Storage.prototype.removeItem = function (key) {
      if (key === tasks && w.qa232RemoveFailure) throw new DOMException('Synthetic remove failure', 'SecurityError')
      return remove.call(this, key)
    }
  }, tasks)
  const requests = await askTools(page, ['clear_verification_history'])
  const modal = page.locator('.ant-modal-confirm:visible').filter({ hasText: 'CLEAR verification task history' })
  await expect(modal).toBeVisible()
  await modal.locator('.ant-btn-primary').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA232-HISTORY-DONE')
  expect(JSON.stringify(requests.at(-1).messages)).toContain('could not be cleared')
  expect(await stored(page, tasks)).toBe(prior)
  await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveCount(1)
  await page.evaluate(() => { (window as any).qa232RemoveFailure = false })
  // A fresh explicit turn, not an automatic retry of a rejected write.
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  const retry = await askTools(page, ['clear_verification_history'])
  await expect(modal).toBeVisible()
  await modal.locator('.ant-btn-primary').click()
  await expect.poll(() => retry.length).toBe(2)
  await expect(page.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveCount(0)
  expect(await stored(page, tasks)).toBeNull()
  await expect(page.locator(warning)).toHaveCount(0)
})
