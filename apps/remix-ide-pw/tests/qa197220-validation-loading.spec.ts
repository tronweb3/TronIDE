import { test, expect } from '@playwright/test'
import { blockCompilerSources, gotoHome, readSavedFile } from './helpers'
import { createWorkspaceBundle } from '../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'

for (const [locale, message] of [
  ['en', 'Workspace hand-off tools could not be loaded. Check your connection and try again.'],
  ['zh-CN', '无法加载工作区交接工具。请检查网络连接后重试。'],
  ['zh-TW', '無法載入工作區交接工具。請檢查網路連線後重試。']
]) {
  test(`QA197220 cold validation ${locale}: load failure preserves bytes and explicit retry imports`, { tag: '@gate' }, async ({ page }) => {
    const content = '// synthetic hand-off bytes\n'
    const bundle = createWorkspaceBundle({ workspaceName: 'synthetic-cold-validation', files: { 'ColdValidation.sol': content } })
    let blocked = true; let loads = 0
    // Webpack emits this shared validation dependency as a numeric chunk.
    // Identify the actual module payload rather than assuming its import hint
    // survives splitChunks or hard-coding a build-specific chunk number.
    await page.route(/\/\d+\.[a-f0-9]+\.js(?:\?|$)/, async route => {
      const response = await route.fetch()
      const body = await response.body()
      if (body.includes(Buffer.from('Workspace name is invalid for a portable backup.'))) {
        loads++
        if (blocked) return route.abort('failed')
      }
      return route.fulfill({ response, body })
    })
    await blockCompilerSources(page); await gotoHome(page)
    expect(loads).toBe(0)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    const upload = async () => {
      const chooser = page.waitForEvent('filechooser')
      await page.locator('[data-id="landingWorkspaceBundleImport"]').click()
      await (await chooser).setFiles({ name: 'synthetic-cold.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bundle)) })
    }
    await upload()
    await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText(message)
    expect(loads).toBe(1)
    expect(await readSavedFile(page, 'ColdValidation.sol')).toBe('')
    await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toHaveCount(0)
    await page.locator('#modal-footer-ok').click()
    blocked = false
    await upload()
    await expect(page.locator('[data-id="landingWorkspaceBundlePreview"]')).toBeVisible()
    expect(loads).toBe(2)
    expect(await readSavedFile(page, 'ColdValidation.sol')).toBe('')
    await page.locator('#modal-footer-ok').click()
    await expect.poll(() => readSavedFile(page, 'ColdValidation.sol')).toBe(content)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect.poll(() => readSavedFile(page, 'ColdValidation.sol')).toBe(content)
    // All product assertions are complete. Retire the test-only interceptor
    // before context disposal cancels unrelated background chunk requests.
    await page.unrouteAll({ behavior: 'ignoreErrors' })
  })
}
