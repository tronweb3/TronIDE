import { test, expect, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { gotoHome, ensureSidePanel, expandRunModule } from './helpers'

async function openTools (page: Page, id: string) {
  await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await expandRunModule(page, id)
  return page.locator(`[data-id="${id}"]`)
}

test('B02: changing the recovery salt locks sync and subsequent ciphertext uses the visible salt', { tag: '@gate' }, async ({ page }) => {
  const card = await openTools(page, 'encryptedSyncCard')
  const status = card.locator('[data-id="encryptedSyncStatus"]')
  const phrase = card.locator('[data-id="encryptedSyncPassphrase"]')
  const salt = card.locator('[data-id="encryptedSyncSalt"]')
  if (!await card.locator('[data-id="encryptedSyncSalt"]').isVisible()) await card.locator('[data-id="encryptedSyncAdvanced"] summary').click()
  await card.locator('[data-id="encryptedSyncGenerateSalt"]').click()
  const first = await salt.inputValue()
  await phrase.fill('disposable-qa-passphrase-2026')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(status).toContainText('Unlocked for this tab')
  if (!await card.locator('[data-id="encryptedSyncSalt"]').isVisible()) await card.locator('[data-id="encryptedSyncAdvanced"] summary').click()
  await card.locator('[data-id="encryptedSyncGenerateSalt"]').click()
  const second = await salt.inputValue()
  expect(second).not.toBe(first)
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeDisabled()
  await expect(status).toContainText(/unlock again|Unlock again/)
  await phrase.fill('disposable-qa-passphrase-2026')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(status).toContainText('Unlocked for this tab')
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(status).toContainText('Latest encrypted backup saved')
  const downloaded = page.waitForEvent('download')
  await card.locator('[data-id="encryptedSyncDownload"]').click()
  const entries = JSON.parse(await readFile((await (await downloaded).path())!, 'utf8'))
  expect(entries[0].envelope.salt).toBe(second)
  await salt.fill(first)
  await expect(card.locator('[data-id="encryptedSyncQueue"]')).toBeDisabled()
  await expect(status).toContainText(/unlock again|Unlock again/)
})

test('B01: multi-entry backup selects the requested ciphertext, previews and restores into an empty workspace', { tag: '@gate' }, async ({ page, browser }) => {
  test.setTimeout(120_000)
  const card = await openTools(page, 'encryptedSyncCard')
  if (!await card.locator('[data-id="encryptedSyncSalt"]').isVisible()) await card.locator('[data-id="encryptedSyncAdvanced"] summary').click()
  await card.locator('[data-id="encryptedSyncGenerateSalt"]').click()
  const salt = await card.locator('[data-id="encryptedSyncSalt"]').inputValue()
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill('disposable-multi-backup-2026')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')
  const downloaded = page.waitForEvent('download')
  await card.locator('[data-id="encryptedSyncDownload"]').click()
  const [entry] = JSON.parse(await readFile((await (await downloaded).path())!, 'utf8'))
  // The unselected entry is intentionally invalid: falling back to the first
  // ciphertext must fail, whereas explicit selection of the second succeeds.
  const entries = [{ ...entry, id: 'unselected-backup', envelope: { ...entry.envelope, ciphertext: 'invalid' } }, { ...entry, id: 'selected-backup' }]
  const secondContext = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const target = await secondContext.newPage()
    await gotoHome(target)
    await target.locator('[data-id="workspaceCreate"]').click()
    const name = `qa-multi-restore-${Date.now()}`
    await target.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
    await target.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
    await target.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(target.locator('select[data-id="workspacesSelect"]')).toHaveValue(name)
    await ensureSidePanel(target, 'udapp', '#runTabView')
    await expandRunModule(target, 'encryptedSyncCard')
    const restored = target.locator('[data-id="encryptedSyncCard"]')
    await restored.locator('[data-id="encryptedSyncAdvanced"] summary').click()
    await restored.locator('[data-id="encryptedSyncSalt"]').fill(salt)
    await restored.locator('[data-id="encryptedSyncPassphrase"]').fill('disposable-multi-backup-2026')
    await restored.locator('[data-id="encryptedSyncUnlock"]').click()
    await expect(restored.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')
    const chooser = target.waitForEvent('filechooser')
    await restored.locator('[data-id="encryptedSyncRestore"]').click()
    await (await chooser).setFiles({ name: 'qa-multi.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(entries)) })
    const select = target.locator('[data-id="encryptedRestoreEntry"]')
    await expect(select).toHaveValue('')
    await select.selectOption('1')
    await target.locator('#modal-footer-ok').click()
    await expect(target.locator('[data-id="encryptedRestorePreview"]')).toContainText(name)
    await expect(target.locator('[data-id="encryptedRestorePreview"]')).toContainText(/Add [1-9][0-9]* file\(s\)/)
    await target.locator('#modal-footer-ok').click()
    await expect(restored.locator('[data-id="encryptedSyncStatus"]')).toContainText(/Restored [1-9][0-9]* file\(s\)/)
  } finally { await secondContext.close() }
})

test('B03/O01: snapshot quota failures are session-only and deleting asks before changing state', { tag: '@gate' }, async ({ page }) => {
  // Fault injection is confined to this disposable browser context, never the
  // user's Chrome profile; only VM snapshot persistence is denied.
  await page.addInitScript(() => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key === 'tronide.vm.snapshots.v1') throw new DOMException('QA quota fixture', 'QuotaExceededError')
      return save.call(this, key, value)
    }
  })
  const card = await openTools(page, 'vmSnapshotsCard')
  await card.locator('[data-id="vmSnapshotLabel"]').fill('qa-session-only')
  await card.locator('[data-id="vmSnapshotCreate"]').click()
  await expect(page.locator('[data-shared="tooltipPopup"]')).toContainText('saved for this session')
  const row = card.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'qa-session-only' })
  await expect(row).toContainText(' · vm')
  await expect(row).not.toContainText('localStorage')
  expect(await page.evaluate(() => localStorage.getItem('tronide.vm.snapshots.v1'))).toBeNull()
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('qa-session-only'); await dialog.dismiss() })
  await row.locator('[data-id="vmSnapshotDelete"]').click()
  await expect(row).toHaveCount(1)
  page.once('dialog', dialog => dialog.accept())
  await row.locator('[data-id="vmSnapshotDelete"]').click()
  await expect(row).toHaveCount(0)
})

test('O02/O03: 51st history row is reachable and global clear is explicit and cancellable', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => {
    const entries = Array.from({ length: 51 }, (_, i) => ({ id: `qa-history-${i}`, provider: 'vm', networkId: 'vm', sessionId: 'previous-qa', workspace: 'qa', status: 'success', lifecycleStatus: 'success', contractName: `History ${i}`, createdAt: Date.now() - i, events: [] }))
    entries.push({ ...entries[0], id: 'hidden-nile', provider: 'injected', networkId: 'nile' })
    localStorage.setItem('tronide.tron.transaction-history.v1', JSON.stringify(entries))
  })
  const card = await openTools(page, 'transactionHistoryCard')
  const rows = card.locator('[data-id="transactionHistoryRow"]')
  await expect(rows).toHaveCount(50)
  await card.locator('[data-id="transactionHistoryMore"]').click()
  await expect(rows).toHaveCount(51)
  await expect(card.locator('[data-id="transactionHistoryMore"]')).toBeHidden()
  await expect(card.locator('[data-id="transactionHistoryCount"]')).toContainText('Showing 51')
  await expect(card.locator('[data-id="transactionHistoryClear"]')).toHaveText('Clear all')
  page.once('dialog', async dialog => { expect(dialog.message()).toContain('across all environments'); await dialog.dismiss() })
  await card.locator('[data-id="transactionHistoryClear"]').click()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.tron.transaction-history.v1')!).length)).toBe(52)
})

test('O04/O05/O06: VM gives actionable bridge guidance and populated DApp fields keep visible labels', { tag: '@gate' }, async ({ page }) => {
  const bridge = await openTools(page, 'tronBoxFullNodeIntegrationCard')
  await expect(bridge.locator('[data-id="fullNodeWizardRefresh"]')).toBeDisabled()
  await expect(bridge.locator('[data-id="fullNodeWizardMessage"]')).toContainText('Injected TronWeb')
  await expect(bridge.locator('[data-id="tronBoxConnectionHelp"]')).toContainText('TronBox export and read-only FullNode diagnostics')
  await expect(bridge).toContainText('Use Solidity compiler and Deploy & Run')
  await expect(bridge.locator('[data-id="tronBoxHelperMessage"], [data-id="tronBoxHelperStatus"], [data-id="tronBoxTaskStatus"], [data-id="tronBoxTaskCancel"]')).toHaveCount(0)
  await expandRunModule(page, 'dappWorkbenchCard')
  const card = page.locator('[data-id="dappWorkbenchCard"]')
  await card.locator('[data-id="dappAddress"]').fill('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb')
  await card.locator('[data-id="dappContractName"]').fill('QAStorage')
  for (const [id, name] of [['dappAddress', 'Contract address'], ['dappContractName', 'Contract name'], ['dappNetwork', 'Network'], ['dappDirectory', 'Project directory'], ['dappAbi', 'Contract ABI (optional)']]) {
    await expect(card.locator(`label[for="${id}"]`)).toHaveText(name)
    await expect(card.locator(`[data-id="${id}"]`)).toHaveAttribute('id', id)
  }
})

for (const [locale, guidance, refresh] of [
  ['zh-CN', '当前公开版支持 TronBox 导出及 FullNode 只读诊断，不提供通过助手执行本地编译、测试或部署的功能。', '运行只读检查'],
  ['zh-TW', '目前公開版支援 TronBox 匯出及 FullNode 唯讀診斷，不提供透過助手執行本機編譯、測試或部署的功能。', '執行唯讀檢查']
]) {
  test(`QA250 #65 ${locale} public TronBox guidance preserves VM read-only diagnostics`, { tag: '@gate' }, async ({ page }) => {
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    const card = await openTools(page, 'tronBoxFullNodeIntegrationCard')
    await expect(card.locator('[data-id="tronBoxConnectionHelp"]')).toHaveText(guidance)
    await expect(card.locator('[data-id="fullNodeWizardRefresh"]')).toHaveText(refresh)
    await expect(card.locator('[data-id="fullNodeWizardRefresh"]')).toBeDisabled()
    await expect(card.locator('[data-id="fullNodeWizardMessage"]')).toContainText('Injected TronWeb')
    await expect(card.locator('[data-id="tronBoxHelperMessage"], [data-id="tronBoxHelperStatus"], [data-id="tronBoxTaskStatus"], [data-id="tronBoxTaskCancel"]')).toHaveCount(0)
  })
}
