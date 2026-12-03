import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, getEditorText, readSavedFile } from './helpers'
const source = 'pragma solidity ^0.8.0; contract ReviewFeedback { function value() external pure returns(uint) { return 62; } }'
const filename = 'ReviewFeedback.sol'
const id = (name: string) => `[data-id="${name}"]`
async function prepare (page: Page, locale: string) {
  await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
  // Keep the same-origin compiler available for the explicit retry oracle.
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page); await ensureFilePanel(page)
  await page.locator(id('fileExplorerFileUpload')).setInputFiles({ name: filename, mimeType: 'text/plain', buffer: Buffer.from(source) })
  await page.locator(id('treeViewLitreeViewItem' + filename)).click()
  await expect.poll(() => getEditorText(page)).toBe(source)
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
}
async function review (page: Page) {
  const toggle = page.locator(id('aiReviewModeToggle'))
  if (!await toggle.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  await toggle.check(); await expect(toggle).toBeChecked()
  return toggle
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA250 #62 ${locale} cold Review save handler failure is actionable and same-session retry compiles`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    let failing = true; let blocked = 0; let loaded = 0
    await page.route(/\/workspace-editor-transition\.[a-f0-9]+\.js(?:\?.*)?$/, route => {
      if (failing) { blocked++; return route.abort('failed') }
      loaded++; return route.continue()
    })
    await prepare(page, locale)
    await ensureSidePanel(page, 'solidity', id('compilerContainerCompileBtn'))
    await useBuiltinCompiler(page)
    if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
    const toggle = await review(page)
    expect(blocked, 'fixture must reach the checked-save cold import, not fail during setup').toBe(0)
    await page.locator(id('tabProxyCompileCurrent')).click()
    const modal = page.locator(id('modalDialogContainer'))
    await expect(modal).toContainText(locale === 'en' ? 'Could not load the save handler. Retry saving the file.' : locale === 'zh-CN' ? '无法加载保存功能，请重试保存文件。' : '無法載入儲存功能，請重試儲存檔案。')
    await expect(modal).not.toContainText('Loading chunk')
    expect(blocked).toBe(1); expect(loaded).toBe(0)
    expect(await getEditorText(page)).toBe(source); expect(await readSavedFile(page, filename)).toBe(source)
    await expect(toggle).toBeChecked()
    await info.attach('missing-handler', { body: JSON.stringify({ locale, blocked, text: await modal.textContent() }), contentType: 'application/json' })
    await modal.getByRole('button', { name: /^(OK|确定|確定)$/ }).click()
    failing = false
    await page.locator(id('tabProxyCompileCurrent')).click()
    await expect(page.locator(id('compiledContracts'))).toContainText('ReviewFeedback', { timeout: 30000 })
    expect(loaded).toBe(1); expect(await readSavedFile(page, filename)).toBe(source); await expect(toggle).toBeChecked()
  })
}
for (const locale of ['zh-CN', 'zh-TW']) {
  test(`QA250 #63 ${locale} dirty Review reload offers an achievable recovery and preserves the draft`, { tag: '@gate' }, async ({ page }, info) => {
    await prepare(page, locale)
    const toggle = await review(page)
    // A retained pre-Review draft can coexist with read-only controls. Trigger
    // Ace's actual change event; do not write or replace the stored file.
    const draft = source + '\n// retained unsaved draft'
    await page.evaluate(draft => (document.getElementById('input') as any).editor.session.setValue(draft), draft)
    let navigations = 0
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++ })
    await page.locator(id('headerWalletConnect')).click()
    const reload = page.locator(id('headerWalletReload')); await expect(reload).toBeVisible(); await reload.click()
    const notice = page.locator('.ant-message-notice-content').filter({ hasText: /保存|儲存/ })
    await expect(notice).toContainText(locale === 'zh-CN' ? /复制工作区.*关闭审查模式/ : /複製工作區.*關閉審查模式/)
    await expect(notice).not.toContainText(locale === 'zh-CN' ? '请先保存更改' : '請先儲存變更')
    expect(navigations).toBe(0); expect(await getEditorText(page)).toBe(draft); expect(await readSavedFile(page, filename)).toBe(source)
    await expect(toggle).toBeChecked(); await expect(reload).toBeEnabled()
    await info.attach('review-reload-refusal', { body: JSON.stringify({ locale, navigations, text: await notice.textContent(), draft }), contentType: 'application/json' })
    // Follow the offered existing public recovery: leaving Review saves the
    // retained draft through the guarded durable path, then reload is safe.
    await page.locator(id('headerWalletConnectDismiss')).click()
    await toggle.uncheck(); await expect(toggle).not.toBeChecked()
    await expect.poll(() => readSavedFile(page, filename)).toBe(draft)
    await page.locator(id('headerWalletConnect')).click()
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.locator(id('headerWalletReload')).click()])
    await expect.poll(() => getEditorText(page)).toBe(draft)
  })
}
