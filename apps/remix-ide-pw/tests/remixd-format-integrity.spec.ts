import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { gotoHome, getEditorText, blockCompilerSources } from './helpers'

// Opt-in integration: run the release's real, authenticated remixd against an
// explicitly owned fixture directory. No wallet, RPC or filesystem stub.
const fixture = process.env.TRONIDE_REMIXD_FIXTURE
async function connect (page: Page) {
  await gotoHome(page)
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
  const connect = page.locator('[data-id="modalDialogContainer"] #modal-footer-ok')
  await expect(connect).toContainText('Connect')
  await connect.click()
  await expect(connect).toBeHidden({ timeout: 30_000 })
  const heading = page.getByRole('heading', { name: 'File explorers', exact: true })
  if (!await heading.isVisible()) await page.locator('#icon-panel div[plugin="filePanel"]').click()
  await expect(heading).toBeVisible()
  await expect(page.locator('[data-path]:visible').first()).toBeVisible()
}
async function format (page: Page, name: string) {
  const file = page.locator(`[data-path="${name}"]`).first()
  await file.click()
  await expect(page.locator('#input')).toBeVisible()
  await file.click({ button: 'right' })
  const menu = page.locator('[id="menuitemformat code"]')
  await expect(menu).toBeVisible(); await menu.press('Enter')
}
test.beforeEach(async ({ page }) => {
  test.skip(!fixture, 'Requires an explicitly owned fixture directory and real remixd on loopback')
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
})

test('R3-04: real remixd formats sol/js/ts/json, synchronizes disk and editor, and preserves Undo', async ({ page }) => {
  const cases = [
    ['qa-format.sol', 'pragma solidity ^0.8.6; contract A{uint256 x;}', 'contract A {'],
    ['qa-format.js', 'const x={answer:42};', 'const x ='],
    ['qa-format.ts', 'const x:number=42;', 'x: number'],
    ['qa-format.json', '{"answer":42}', '"answer": 42']
  ]
  for (const [name, text] of cases) await fs.writeFile(path.join(fixture!, name), text)
  await connect(page)
  for (const [name, original, marker] of cases) {
    await format(page, name)
    await expect.poll(() => fs.readFile(path.join(fixture!, name), 'utf8')).toContain(marker)
    const saved = await fs.readFile(path.join(fixture!, name), 'utf8')
    await expect.poll(() => getEditorText(page)).toBe(saved)
    await page.locator('#input textarea').press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
    await expect.poll(() => getEditorText(page)).toBe(original)
  }
})

test('R3-04: real remixd rejects a disk change made while the formatter loads', async ({ page }) => {
  const name = 'qa-format-race.sol'
  const original = 'pragma solidity ^0.8.6; contract Old{uint256 x;}'
  const newer = 'pragma solidity ^0.8.6; contract Newer{uint256 changed;}'
  await fs.writeFile(path.join(fixture!, name), original)
  let release = () => {}; let held = false
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(/code-formatter.*\.js(?:\?|$)/, async route => { held = true; await pending; await route.continue() })
  await connect(page)
  await format(page, name)
  try {
    await expect.poll(() => held).toBe(true)
    await fs.writeFile(path.join(fixture!, name), newer)
    release()
    await expect(page.locator('[data-shared="tooltipPopup"]')).toContainText('Your edits were kept')
    expect(await fs.readFile(path.join(fixture!, name), 'utf8')).toBe(newer)
  } finally { release() }
})

test('QA-22: real RemixD keeps header and explorer in sync and restores the previous workspace twice', async ({ page }) => {
  test.setTimeout(120_000)
  await gotoHome(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  const workspace = 'qa-remixd-return'
  await page.locator('[data-id="modalDialogCustomPromptTextCreate"]').fill(workspace)
  await page.locator('[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(workspace)
  for (let cycle = 0; cycle < 2; cycle++) {
    await connect(page)
    await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ')
    await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText('localhost')
    await page.getByRole('treeitem', { name: ' README.md', exact: true }).click()
    await expect.poll(() => getEditorText(page)).toContain('Synthetic project')
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentDeactivateButtonremixd"]').click()
    await page.locator('#icon-panel div[plugin="filePanel"]').click()
    await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(workspace)
    await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(workspace)
    await expect(page.getByRole('treeitem', { name: ' README.md', exact: true })).toHaveCount(0)
    await expect(page.locator('[data-id="modalDialogContainer"]')).toBeHidden()
    await expect(page.locator('[data-id="workspacesSelect"] option[value="null"]')).toHaveCount(0)
  }
})

test('QA209 real remixd blocks direct plugin writes in Review and restores editing after leaving', async ({ page }) => {
  const name = 'qa209-review.js'
  await fs.writeFile(path.join(fixture!, name), 'const kept = 1;\n')
  await connect(page)
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') !== 'true') await header.click()
  await page.locator('[data-id=aiReviewModeToggle]').check()
  await page.locator(`[data-path="${name}"]`).first().click()
  await expect.poll(() => getEditorText(page)).toContain('const kept = 1;')
  const input = page.locator('#terminalCliInput')
  await input.fill(`(async()=>{try{await remix.call('remixd','set','${name}','must not land');console.log('QA209_DIRECT_UNEXPECTED')}catch(e){console.log('QA209_DIRECT_BLOCKED',e.message)}})()`)
  await input.press('Enter')
  await expect(page.locator('#journal')).toContainText('QA209_DIRECT_BLOCKED')
  await expect(page.locator('#journal')).toContainText('Review mode')
  expect(await fs.readFile(path.join(fixture!, name), 'utf8')).toBe('const kept = 1;\n')
  await page.locator('[data-id=aiReviewModeToggle]').click()
  await expect(page.locator('[data-id=aiReviewModeToggle]')).not.toBeChecked()
  await page.locator('#input textarea').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+End' : 'Control+End')
  await page.keyboard.type('// editable again')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect.poll(() => fs.readFile(path.join(fixture!, name), 'utf8')).toContain('// editable again')
  expect(await getEditorText(page)).toContain('// editable again')
})
