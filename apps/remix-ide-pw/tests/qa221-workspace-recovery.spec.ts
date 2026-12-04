import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

const key = 'tronide.workspace-operation-journal.v1'
const review = '[data-id="landingWorkspaceRecoveryReview"]'
const rows = '[data-id="landingWorkspaceRecoveryEntry"]'
const ack = '[data-id="landingWorkspaceRecoveryAcknowledge"]'

test.setTimeout(90000)

async function showRecoveryTools (page: Page) {
  const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}

async function prepare (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  const workspace = await page.locator('#workspacesSelect').inputValue()
  expect(workspace).toBeTruthy()
  await page.evaluate(async ({ key, workspace }) => {
    const fs = (window as any).remixFileSystem
    fs.writeFileSync(`/.workspaces/${workspace}/qa221-recovery.txt`, 'USER FILE MUST REMAIN')
    await (window as any).tronideWorkspaceStorage.whenIdle()
    // Model durable records left by an earlier failed/interrupted process.
    // Native tests separately exercise the real journal producers and failures.
    localStorage.setItem(key, JSON.stringify(['failed', 'pending', 'completed'].map((state, index) => ({
      schemaVersion: 1,
      id: `qa221-record-${index}`,
      revision: index + 1,
      operation: `QA221 ${state}`,
      workspace,
      state,
      stage: state,
      paths: ['qa221-recovery.txt'],
      updatedAt: Date.now(),
      history: [{ stage: state, error: state === 'failed' ? 'Original import failure <b>raw</b>' : '', rollbackErrors: state === 'failed' ? ['qa221-recovery.txt'] : [] }]
    }))))
  }, { key, workspace })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await showRecoveryTools(page)
  await expect(page.locator(review)).toContainText('2')
  return workspace
}

async function records (page: Page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) || '[]'), key)
}

for (const [locale, label, rollback] of [
  ['en', 'Mark as handled', 'Paths not rolled back:'],
  ['zh-CN', '标记已处理', '未能回滚的路径：'],
  ['zh-TW', '標記已處理', '未能復原的路徑：']
]) {
  test(`QA221 #4 @gate: ${locale} review keeps failed records and acknowledges exactly one without changing files`, async ({ page }) => {
    const workspace = await prepare(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await page.locator(review).click()
    await expect(page.locator(rows)).toHaveCount(2)
    const failed = page.locator(rows).filter({ hasText: 'QA221 failed' })
    await expect(failed).toContainText('Original import failure <b>raw</b>')
    await expect(failed).toContainText(rollback)
    await expect(failed.locator('b')).toHaveCount(0)
    await expect(failed.locator(ack)).toHaveText(label)
    const before = await records(page)
    await page.locator('#modal-footer-ok').click()
    expect(await records(page)).toEqual(before)
    await page.locator(review).click()
    await failed.locator(ack).click()
    await expect(page.locator(rows)).toHaveCount(1)
    await expect(page.locator(review)).toContainText('1')
    expect((await records(page)).map((entry: any) => entry.id)).toEqual(['qa221-record-1', 'qa221-record-2'])
    await page.locator('#modal-footer-ok').click()
    await page.reload({ waitUntil: 'domcontentloaded' })
    await showRecoveryTools(page)
    await expect(page.locator(review)).toContainText('1')
    await page.locator(review).click()
    await page.locator(ack).click()
    await expect(page.locator(rows)).toHaveCount(0)
    await expect(page.locator('[data-id="landingWorkspaceRecoveryNone"]')).toBeVisible()
    expect((await records(page)).map((entry: any) => entry.id)).toEqual(['qa221-record-2'])
    expect(await page.evaluate(workspace => String((window as any).remixFileSystem.readFileSync(`/.workspaces/${workspace}/qa221-recovery.txt`, 'utf8')), workspace)).toBe('USER FILE MUST REMAIN')
  })
}

for (const failure of ['stale', 'storage']) {
  test(`QA221 #4 @gate: ${failure} acknowledgement remains visible and can be reviewed again`, async ({ page }) => {
    await prepare(page)
    await page.locator(review).click()
    await page.evaluate(({ key, failure }) => {
      if (failure === 'stale') {
        const entries = JSON.parse(localStorage.getItem(key)!)
        entries[0].revision = 100
        entries[0].history.push({ stage: 'failed', error: 'newer failure must remain' })
        localStorage.setItem(key, JSON.stringify(entries))
      } else {
        const original = Storage.prototype.setItem
        ;(window as any).qa221RestoreJournalWrite = () => { Storage.prototype.setItem = original }
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new Error('Synthetic journal quota refusal')
          return original.call(this, name, value)
        }
      }
    }, { key, failure })
    const before = await records(page)
    const failed = page.locator(rows).filter({ hasText: 'QA221 failed' })
    await failed.locator(ack).click()
    await expect(failed.locator('[role="alert"]')).toContainText(failure === 'stale' ? 'record or workspace changed' : 'Synthetic journal quota refusal')
    await expect(failed.locator(ack)).toBeEnabled()
    expect(await records(page)).toEqual(before)
    if (failure === 'storage') await page.evaluate(() => (window as any).qa221RestoreJournalWrite())
    await page.locator('#modal-footer-ok').click()
    // Reopening must read the current record, not reuse the stale Home cache.
    await page.locator(review).click()
    await failed.locator(ack).click()
    await expect(page.locator(rows)).toHaveCount(1)
    expect((await records(page)).map((entry: any) => entry.id)).toEqual(['qa221-record-1', 'qa221-record-2'])
  })
}
