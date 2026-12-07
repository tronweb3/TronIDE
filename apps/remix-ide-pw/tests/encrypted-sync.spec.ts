import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { dismissWelcomeModal, expandRunModule, readSavedFile } from './helpers'

test('Deploy & Run utility modules start collapsed and can be expanded independently', { tag: '@gate' }, async ({ page }) => {
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()

  const moduleIds = [
    'tronBoxFullNodeIntegrationCard',
    'vmSnapshotsCard',
    'transactionHistoryCard',
    'zkTeachingCard',
    'encryptedSyncCard',
    'dappWorkbenchCard',
    'deployedContractsCard'
  ]
  for (const id of moduleIds) {
    const card = page.locator(`[data-id="${id}"]`)
    const toggle = card.locator(`[data-id="${id}Toggle"]`)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(card.locator(`[data-id="${id}Body"]`)).toBeHidden()
  }
  const recorder = page.locator('[data-id="recorderCard"]')
  const recorderToggle = recorder.locator('[data-id="recorderCardToggle"]')
  await expect(recorderToggle).toHaveAttribute('aria-expanded', 'false')
  await recorderToggle.click()
  await expect(recorder.getByText(/Transactions created in JavaScript VM/)).toBeVisible()
  await recorderToggle.click()
  await expect(recorderToggle).toHaveAttribute('aria-expanded', 'false')

  const snapshots = page.locator('[data-id="vmSnapshotsCard"]')
  await expandRunModule(page, 'vmSnapshotsCard')
  await expect(snapshots.locator('[data-id="vmSnapshotLabel"]')).toBeVisible()
  await snapshots.locator('[data-id="vmSnapshotsCardToggle"]').click()
  await expect(snapshots.locator('[data-id="vmSnapshotsCardToggle"]')).toHaveAttribute('aria-expanded', 'false')
  await expect(snapshots.locator('[data-id="vmSnapshotsCardBody"]')).toBeHidden()

  await expandRunModule(page, 'encryptedSyncCard')
  await expect(page.locator('[data-id="encryptedSyncPassphrase"]')).toHaveAttribute('placeholder', 'Recovery passphrase (12+ characters)')
  await expect(page.locator('[data-id="encryptedSyncSalt"]')).toHaveAttribute('placeholder', 'Recovery salt (base64)')
})

test('D13: encrypted sync unlocks, queues ciphertext, downloads and survives reload', { tag: '@gate' }, async ({ page }) => {
  await page.goto('/')
  const expectDefaultWorkspace = async () => {
    await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toContainText('default_workspace')
    await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
    await expect.poll(() => readSavedFile(page, 'contracts/1_Storage.sol')).toContain('pragma solidity')
  }
  await expectDefaultWorkspace()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await page.evaluate(() => localStorage.removeItem('tronide.encrypted-sync.outbox.v1'))
  await page.reload()
  await expectDefaultWorkspace()
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()

  const card = page.locator('[data-id="encryptedSyncCard"]')
  await expect(card).toBeVisible()
  await expandRunModule(page, 'encryptedSyncCard')
  if (!await card.locator('[data-id="encryptedSyncSalt"]').isVisible()) await card.locator('[data-id="encryptedSyncAdvanced"] summary').click()
  await card.locator('[data-id="encryptedSyncGenerateSalt"]').click()
  const salt = card.locator('[data-id="encryptedSyncSalt"]')
  await expect(salt).not.toHaveValue('')
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill('local-test-passphrase-2026')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')

  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')

  const downloadPromise = page.waitForEvent('download')
  await card.locator('[data-id="encryptedSyncDownload"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/^tronide-encrypted-sync-outbox-\d{4}-.*\.json$/)
  const outbox = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(outbox).toHaveLength(1)
  expect(outbox[0].envelope.algorithm).toBe('AES-GCM')
  expect(outbox[0].envelope.ciphertext).not.toBe('[encrypted]')
  expect(JSON.stringify(outbox)).not.toContain('pragma solidity')

  await card.locator('[data-id="encryptedSyncClose"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Locked. The in-memory recovery key was discarded')

  await page.reload()
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  const reloadedCard = page.locator('[data-id="encryptedSyncCard"]')
  await expandRunModule(page, 'encryptedSyncCard')
  await expect(reloadedCard.locator('[data-id="encryptedSyncStatus"]')).toContainText('Locked; 1 encrypted bundle(s) pending')
})

for (const automatic of [false, true]) test(`D13: an encrypted bundle restores in an independent browser context (${automatic ? 'backup salt' : 'unlocked key'})`, { tag: '@gate' }, async ({ page, browser }) => {
  test.setTimeout(120_000)
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('#icon-panel div[plugin="udapp"]').click()
  const card = page.locator('[data-id="encryptedSyncCard"]')
  await expect(card).toBeVisible()
  await expandRunModule(page, 'encryptedSyncCard')
  if (!await card.locator('[data-id="encryptedSyncSalt"]').isVisible()) await card.locator('[data-id="encryptedSyncAdvanced"] summary').click()
  await card.locator('[data-id="encryptedSyncGenerateSalt"]').click()
  const salt = await card.locator('[data-id="encryptedSyncSalt"]').inputValue()
  await card.locator('[data-id="encryptedSyncPassphrase"]').fill('cross-context-passphrase-2026')
  await card.locator('[data-id="encryptedSyncUnlock"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')
  await card.locator('[data-id="encryptedSyncQueue"]').click()
  await expect(card.locator('[data-id="encryptedSyncStatus"]')).toContainText('Latest encrypted backup saved')

  const downloadPromise = page.waitForEvent('download')
  await card.locator('[data-id="encryptedSyncDownload"]').click()
  const outboxPath = (await (await downloadPromise).path())!

  const secondContext = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const secondPage = await secondContext.newPage()
    await secondPage.goto('/')
    await dismissWelcomeModal(secondPage)
    await secondPage.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    await secondPage.locator('[data-id="workspaceCreate"]').click()
    const emptyWorkspaceName = `encrypted-sync-restore-${Date.now()}`
    await secondPage.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(emptyWorkspaceName)
    await secondPage.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
    await secondPage.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(secondPage.locator('select[data-id="workspacesSelect"]')).toHaveValue(emptyWorkspaceName, { timeout: 15_000 })
    await secondPage.locator('#icon-panel div[plugin="udapp"]').click()
    const secondCard = secondPage.locator('[data-id="encryptedSyncCard"]')
    await expect(secondCard).toBeVisible()
    await expandRunModule(secondPage, 'encryptedSyncCard')
    const selectBackup = async () => {
      const chooser = secondPage.waitForEvent('filechooser')
      await secondCard.locator('[data-id="encryptedSyncRestore"]').click()
      await (await chooser).setFiles(outboxPath)
    }
    if (automatic) {
      // No salt copied and no unlock: choose the downloaded backup first.
      await selectBackup()
      await expect(secondPage.locator('[data-id="encryptedRestorePassphrase"]')).toBeVisible()
      await secondPage.locator('#modal-footer-cancel').click()
      await expect(secondCard.locator('[data-id="encryptedSyncStatus"]')).toContainText('Restore cancelled')
      await selectBackup()
      await secondPage.locator('[data-id="encryptedRestorePassphrase"]').fill('wrong-recovery-phrase-2026')
      await secondPage.locator('#modal-footer-ok').click()
      await expect(secondPage.locator('[data-id="encryptedRestoreError"]')).toContainText('recovery key is invalid')
      expect(await readSavedFile(secondPage, 'contracts/1_Storage.sol')).toBe('')
      for (const cancel of [true, false]) {
        // The failed phrase keeps the selected backup open; only reselect after cancelling the preview.
        if (!cancel) await selectBackup()
        await secondPage.locator('[data-id="encryptedRestorePassphrase"]').fill('cross-context-passphrase-2026')
        await secondPage.locator('#modal-footer-ok').click()
        await expect(secondPage.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
        await expect(secondPage.locator('[data-id="encryptedRestorePassphrase"]')).toHaveCount(0)
        expect(await readSavedFile(secondPage, 'contracts/1_Storage.sol')).toBe('')
        if (cancel) await secondPage.locator('#modal-footer-cancel').click()
      }
      await expect(secondCard.locator('[data-id="encryptedSyncSalt"]')).toHaveValue('')
      await expect(secondCard.locator('[data-id="encryptedSyncPassphrase"]')).toHaveValue('')
    } else {
      await secondCard.locator('[data-id="encryptedSyncAdvanced"] summary').click()
      await secondCard.locator('[data-id="encryptedSyncSalt"]').fill(salt)
      await secondCard.locator('[data-id="encryptedSyncPassphrase"]').fill('cross-context-passphrase-2026')
      await secondCard.locator('[data-id="encryptedSyncUnlock"]').click()
      await expect(secondCard.locator('[data-id="encryptedSyncStatus"]')).toContainText('Unlocked for this tab')
      await selectBackup()
    }
    await expect(secondPage.locator('[data-id="encryptedRestorePreview"]')).toBeVisible()
    await secondPage.locator('#modal-footer-ok').click()
    await expect(secondCard.locator('[data-id="encryptedSyncStatus"]')).toContainText('Restored')
    await expect.poll(() => readSavedFile(secondPage, 'contracts/1_Storage.sol')).toContain('contract Storage')
  } finally {
    await secondContext.close()
  }
})
