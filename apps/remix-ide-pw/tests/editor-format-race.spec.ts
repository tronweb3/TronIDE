import { test, expect, Page } from '@playwright/test'
import { gotoHome, createFile, setEditorText, getEditorText, saveCurrentFile, readSavedFile, blockCompilerSources } from './helpers'

async function format (page: Page, path: string) {
  await page.locator(`[data-id="treeViewLitreeViewItem${path}"]`).click({ button: 'right' })
  const item = page.locator('[id="menuitemformat code"]')
  await expect(item).toBeVisible()
  await item.press('Enter')
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
})

for (const locale of ['en', 'zh-CN', 'zh-TW']) test(`R2-01: typing during formatter loading is preserved, with retry and Undo (${locale})`, { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem('tronide.locale', value), locale)
  let release: () => void = () => {}; let held = false
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(/code-formatter.*\.js(?:\?|$)/, async route => { held = true; await pending; await route.continue() })
  await gotoHome(page)
  const path = 'qa-format-race.sol'
  await createFile(page, path)
  const initial = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract RaceFmt{uint256   public x;}'
  await setEditorText(page, initial)
  await saveCurrentFile(page, path, 'RaceFmt')
  await format(page, path)
  try {
    await expect.poll(() => held).toBe(true)
    await page.locator('#input textarea').press('Control+Home')
    await page.locator('#input textarea').press('End')
    await page.locator('#input textarea').pressSequentially(' // QA-NEWER-EDIT')
    const newer = await getEditorText(page)
    expect(newer).toContain('QA-NEWER-EDIT')
    release()
    const keptMessage = locale === 'en' ? 'Your edits were kept.' : locale === 'zh-CN' ? '已取消本次格式化并保留你的编辑' : '已取消本次格式化並保留你的編輯'
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: keptMessage })).toBeVisible()
    expect(await getEditorText(page)).toBe(newer)
    await saveCurrentFile(page, path, 'QA-NEWER-EDIT')
    expect(await readSavedFile(page, path)).toBe(newer)
    await format(page, path)
    await expect.poll(() => getEditorText(page)).toContain('contract RaceFmt {')
    expect(await getEditorText(page)).toContain('QA-NEWER-EDIT')
    await page.locator('#input textarea').press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect.poll(() => getEditorText(page)).toBe(newer)
  } finally { release() }
})

test('R2-01: formatting includes existing unsaved edits rather than requiring a save first', { tag: '@gate' }, async ({ page }) => {
  await gotoHome(page)
  const path = 'qa-format-unsaved.sol'
  await createFile(page, path)
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract Saved{}')
  await saveCurrentFile(page, path, 'Saved')
  const unsaved = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6; contract Unsaved{uint256   public newer;}'
  await setEditorText(page, unsaved)
  await format(page, path)
  await expect.poll(() => getEditorText(page)).toContain('contract Unsaved {')
  expect(await getEditorText(page)).toContain('uint256 public newer;')
  await expect.poll(() => readSavedFile(page, path)).toContain('contract Unsaved {')
  await page.locator('#input textarea').press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect.poll(() => getEditorText(page)).toBe(unsaved)
})

for (const [ext, source, expected] of [
  ['js', 'const value={answer:42};', 'const value = { answer: 42 }'],
  ['ts', 'const value:number=42;', 'const value: number = 42'],
  ['json', '{"answer":42,"enabled":true}', '"answer": 42']
]) test(`R2-01: shared ${ext} formatter keeps the saved and editor contents aligned`, async ({ page }) => {
  await gotoHome(page)
  const path = `qa-format.${ext}`
  await createFile(page, path)
  await setEditorText(page, source)
  await saveCurrentFile(page, path, '42')
  await format(page, path)
  await expect.poll(() => getEditorText(page)).toContain(expected)
  await expect.poll(() => readSavedFile(page, path)).toBe(await getEditorText(page))
})
