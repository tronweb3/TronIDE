import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, readSavedFile, blockCompilerSources } from './helpers'

const key = 'tronide.contractVerification.history'
const tasksKey = 'tronide.contractVerification.tasks.v1'
const bad = [null, 42, false, [], 'bad']
const good = { contractName: 'Kept266', network: 'nile', contractAddress: 'synthetic-address', generatedAt: '2026-10-27T00:00:00Z' }
for (const entry of [{ locale: 'en', kind: 'invalid-only', values: bad }, { locale: 'zh-CN', kind: 'invalid-only', values: bad }, { locale: 'en', kind: 'mixed', values: [null, good, 42] }, { locale: 'en', kind: 'object timestamp', values: [{ generatedAt: { toString: null } }, good] }]) {
  test(`QA266 ${entry.locale} ${entry.kind} package history opens and clears without affecting source or task history`, { tag: '@gate' }, async ({ page }, info) => {
    const source = 'pragma solidity ^0.8.0; contract Keep266 {}'
    const raw = JSON.stringify(entry.values)
    const taskRaw = JSON.stringify([{ id: 'qa266-task', workspace: 'default_workspace', address: 'synthetic-task-address', status: 'unknown' }])
    await page.addInitScript(({ key, tasksKey, raw, taskRaw, locale }) => {
      localStorage.setItem('tronide.locale', locale)
      if (!sessionStorage.getItem('qa266-seeded')) {
        sessionStorage.setItem('qa266-seeded', '1')
        localStorage.setItem(key, raw); localStorage.setItem(tasksKey, taskRaw)
      }
    }, { key, tasksKey, raw, taskRaw, locale: entry.locale })
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'Keep266.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
      await page.locator('#icon-panel div[plugin="pluginManager"]').click()
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    const history = page.locator('[data-id=contractVerificationPackageHistory]')
    await expect(history).toBeVisible()
    await history.locator('summary').click()
    await expect(history.locator('li')).toHaveCount(entry.values.includes(good) ? 1 : 0)
    if (entry.values.includes(good)) await expect(history).toContainText('Kept266')
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(raw)
    await info.attach('history-before-clear', { body: await history.textContent() || '', contentType: 'text/plain' })
    page.once('dialog', dialog => dialog.dismiss())
    await page.locator('[data-id=contractVerificationClearPackageHistory]').click()
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(raw)
    page.once('dialog', dialog => dialog.accept())
    await page.locator('[data-id=contractVerificationClearPackageHistory]').click()
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull()
    expect(await page.evaluate(key => localStorage.getItem(key), tasksKey)).toBe(taskRaw)
    expect(await readSavedFile(page, 'Keep266.sol')).toBe(source)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#icon-panel div[plugin="contractVerification"]')).toHaveCount(1, { timeout: 30000 })
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    await expect(page.locator('[data-id=contractVerificationPackageHistory]')).toHaveCount(0)
    expect(await readSavedFile(page, 'Keep266.sol')).toBe(source)
  })
}

for (const [store, failOn] of [['packages', 'primary'], ['tasks', 'primary'], ['packages', 'backup'], ['tasks', 'backup']]) {
  test(`QA250 #178 ${store} Clear retains recovery access across reload after ${failOn} deletion fails`, { tag: '@gate' }, async ({ page }) => {
    const target = store === 'packages' ? key : tasksKey
    const other = store === 'packages' ? tasksKey : key
    const raw = store === 'packages' ? '[null]' : '{invalid tasks'
    const backupRaw = '{original recovery copy'
    const source = 'pragma solidity ^0.8.0; contract KeepClear178 {}'
    await page.addInitScript(({ target, other, raw, backupRaw, failOn }) => {
      if (!sessionStorage.getItem('qa250-clear-seeded')) {
        sessionStorage.setItem('qa250-clear-seeded', '1')
        localStorage.setItem(target, raw); localStorage.setItem(target + '.corrupt-backup', backupRaw)
        localStorage.setItem(other, '[]')
      }
      const w = window as any; w.qa250DenyHistoryClear = true
      const remove = Storage.prototype.removeItem
      Storage.prototype.removeItem = function (name) {
        if (name === (failOn === 'primary' ? target : target + '.corrupt-backup') && w.qa250DenyHistoryClear) throw new DOMException('Synthetic history removal denied', 'SecurityError')
        return remove.call(this, name)
      }
    }, { target, other, raw, backupRaw, failOn })
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'KeepClear178.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    if (store === 'packages') await page.locator('[data-id=contractVerificationPackageHistory] summary').click()
    const clear = page.locator(`[data-id=${store === 'packages' ? 'contractVerificationClearPackageHistory' : 'contractVerificationClearHistory'}]`)
    page.once('dialog', dialog => dialog.accept()); await clear.click()
    await expect(page.locator('[data-id=contractVerificationHistoryWarning]')).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), target)).toBe(failOn === 'primary' ? raw : null)
    expect(await page.evaluate(key => localStorage.getItem(key + '.corrupt-backup'), target)).toBe(backupRaw)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#icon-panel div[plugin="contractVerification"]')).toHaveCount(1, { timeout: 30000 })
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    await expect(page.locator('[data-id=contractVerificationHistoryWarning]')).toBeVisible()
    if (store === 'packages') await page.locator('[data-id=contractVerificationPackageHistory] summary').click()
    await expect(clear).toBeVisible()
    await page.evaluate(() => { (window as any).qa250DenyHistoryClear = false })
    page.once('dialog', dialog => dialog.accept()); await clear.click()
    expect(await page.evaluate(key => localStorage.getItem(key), target)).toBeNull()
    expect(await page.evaluate(key => localStorage.getItem(key + '.corrupt-backup'), target)).toBeNull()
    expect(await page.evaluate(key => localStorage.getItem(key), other)).toBe('[]')
    expect(await readSavedFile(page, 'KeepClear178.sol')).toBe(source)
  })
}

const task270 = { id: 'qa270-task', key: 'qa270-task', workspace: 'default_workspace', contractName: 'Kept270', network: 'nile', address: 'TSyntheticTaskAddress', sourceFingerprint: 'synthetic-build270', status: 'unknown', updatedAt: 1793062800000 }
for (const entry of [
  { locale: 'en', kind: 'number address', values: [{ ...task270, address: 5 }] },
  { locale: 'zh-CN', kind: 'object address', values: [{ ...task270, address: {} }] },
  { locale: 'zh-TW', kind: 'array address', values: [{ ...task270, address: [] }] },
  { locale: 'en', kind: 'mixed metadata', values: [{ ...task270, address: 5 }, task270, { ...task270, sourceFingerprint: { toString: null } }, { ...task270, extension: {} }, ...['constructor', 'toString', '__proto__'].map(status => ({ ...task270, status }))] },
  { locale: 'en', kind: 'denied Clear', values: [{ ...task270, address: 5 }] }
]) {
  test(`QA270 ${entry.locale} ${entry.kind} history activates and Clear stays usable`, { tag: '@gate' }, async ({ page }, info) => {
    const source = 'pragma solidity ^0.8.0; contract Keep270 {}'
    const raw = JSON.stringify(entry.values); const packageRaw = JSON.stringify([good])
    await page.addInitScript(({ key, tasksKey, raw, packageRaw, locale, deny }) => {
      localStorage.setItem('tronide.locale', locale)
      if (!sessionStorage.getItem('qa270-seeded')) {
        sessionStorage.setItem('qa270-seeded', '1')
        localStorage.setItem(tasksKey, raw); localStorage.setItem(key, packageRaw)
      }
      const w = window as any; w.qa270DenyClear = deny
      const remove = Storage.prototype.removeItem
      Storage.prototype.removeItem = function (name) {
        if (name === tasksKey && w.qa270DenyClear) throw new DOMException('Synthetic task history removal denied', 'SecurityError')
        return remove.call(this, name)
      }
    }, { key, tasksKey, raw, packageRaw, locale: entry.locale, deny: entry.kind === 'denied Clear' })
    await blockCompilerSources(page)
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id=fileExplorerFileUpload]').setInputFiles({ name: 'Keep270.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await expect.poll(() => readSavedFile(page, 'Keep270.sol')).toBe(source)
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
      await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtoncontractVerification"]')
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    await expect(page.locator('[data-id="contractVerificationHistoryWarning"]')).toBeVisible()
    const history = page.locator('[data-id="contractVerificationTaskHistory"]')
    await expect(history).toBeVisible()
    await expect(history.locator('[data-id="contractVerificationTaskHistoryEntry"]')).toHaveCount(entry.kind === 'mixed metadata' ? 4 : 0)
    if (entry.kind === 'mixed metadata') {
      await expect(history).toContainText('Kept270')
      for (const status of ['constructor', 'toString', '__proto__']) await expect(history.locator(`[data-status="${status}"]`)).toContainText('Unknown')
    }
    expect(await page.evaluate(key => localStorage.getItem(key), tasksKey)).toBe(raw)
    await info.attach('task-history-before-clear', { body: await history.textContent() || '', contentType: 'text/plain' })
    const clear = page.locator('[data-id="contractVerificationClearHistory"]')
    page.once('dialog', dialog => dialog.dismiss()); await clear.click()
    expect(await page.evaluate(key => localStorage.getItem(key), tasksKey)).toBe(raw)
    page.once('dialog', dialog => dialog.accept()); await clear.click()
    if (entry.kind === 'denied Clear') {
      expect(await page.evaluate(key => localStorage.getItem(key), tasksKey)).toBe(raw)
      await expect(clear).toBeVisible()
      await page.evaluate(() => { (window as any).qa270DenyClear = false })
      page.once('dialog', dialog => dialog.accept()); await clear.click()
    }
    expect(await page.evaluate(key => localStorage.getItem(key), tasksKey)).toBeNull()
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(packageRaw)
    expect(await readSavedFile(page, 'Keep270.sol')).toBe(source)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#icon-panel div[plugin="contractVerification"]')).toHaveCount(1, { timeout: 30000 })
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    await expect(page.locator('[data-id="contractVerificationTaskHistory"]')).toHaveCount(0)
    expect(await readSavedFile(page, 'Keep270.sol')).toBe(source)
  })
}
