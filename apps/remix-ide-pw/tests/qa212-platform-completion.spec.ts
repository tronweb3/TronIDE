import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { blockCompilerSources, gotoHome, ensureSidePanel, createFile, setEditorText, useBuiltinCompiler } from './helpers'

test.beforeEach(async ({ page }, info) => {
  test.setTimeout(120000)
  if (info.title.includes('breakpoint')) await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  else await blockCompilerSources(page)
})
async function terminal (page: Page) {
  const toggle = page.locator('[data-id=terminalToggleIcon]')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  return page.locator('#terminalCliInput')
}

test('QA212 console shared references remain readable and terminal output survives workspace rename', async ({ page }) => {
  await gotoHome(page)
  const input = await terminal(page)
  await input.fill('const qa212 = { marker: "QA212_SHARED" }; console.log({ p: qa212, q: qa212 });')
  await input.press('Enter')
  await expect(page.locator('#journal')).toContainText('QA212_SHARED')
  await expect(page.locator('#journal')).not.toContainText('[Circular]')
  await ensureSidePanel(page, 'filePanel', '[data-id=workspacesSelect]')
  await page.locator('[data-id=workspaceRename]').click()
  await page.locator('#workspaceRenameName').fill('qa212-renamed')
  await page.locator('[data-id=workspacesModalDialog-modal-footer-ok-react]').click()
  await expect(page.locator('[data-id=terminalWorkspaceScope]')).toContainText('qa212-renamed')
  await expect(page.locator('#journal')).toContainText('QA212_SHARED')
})

test('QA212 terminal preserves unread count and scroll position while asynchronous output arrives', async ({ page }) => {
  await gotoHome(page)
  const input = await terminal(page)
  await input.fill('for (let i=0;i<100;i++) console.log("QA212_OLD_"+i); setTimeout(() => { for (let i=0;i<5;i++) console.log("QA212_NEW_"+i) }, 4500);')
  await input.press('Enter')
  await expect(page.locator('#journal')).toContainText('QA212_OLD_99')
  const output = page.locator('[data-id=terminalContainer]')
  await output.hover(); await page.mouse.wheel(0, -2500)
  await expect.poll(() => output.evaluate(el => el.scrollTop < el.scrollHeight - el.clientHeight - 30)).toBe(true)
  const before = await output.evaluate(el => el.scrollTop)
  await expect(page.locator('#journal')).toContainText('5 new unread log entries', { timeout: 15000 })
  expect(await output.evaluate(el => el.scrollTop)).toBeLessThanOrEqual(before + 50)
  await expect(page.locator('#journal')).toContainText('QA212_NEW_4')
})

test('QA212 failed task-history chunk keeps the chat draft and explicit retry restores history', async ({ page }) => {
  let downloads = 0
  await page.route(/\/ai-task-history[^/]*\.js/, route => ++downloads === 1 ? route.abort('failed') : route.continue())
  await gotoHome(page)
  await ensureSidePanel(page, 'codeAnalysis', '.textarea-wrapper textarea')
  await page.locator('.textarea-wrapper textarea').fill('QA212 draft must survive')
  // Synthetic history state exercises the real lazy render boundary; no model
  // call, credential, or user conversation is used by this fault-injection test.
  await page.locator('.textarea-wrapper textarea').evaluate(async input => {
    let fiber = (input as any)[Object.keys(input).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))!]
    while (fiber) {
      if (typeof fiber.stateNode?.executeAiTool === 'function') {
        await new Promise<void>(resolve => fiber.stateNode.setState({ aiTaskHistory: [{ task: { taskId: 'qa212', goal: 'QA212 recovery', status: 'succeeded', workspace: 'default_workspace' }, steps: [] }] }, resolve))
        return
      }
      fiber = fiber.return
    }
    throw new Error('Chat not ready')
  })
  await expect(page.locator('[data-id=aiTaskHistoryUnavailable]')).toBeVisible()
  await expect(page.locator('.textarea-wrapper textarea')).toHaveValue('QA212 draft must survive')
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') === 'true') await settings.click()
  await page.locator('[data-id=aiTaskHistoryUnavailable]').getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.locator('[data-id=aiTaskTimeline]')).toBeVisible()
  await expect(page.locator('.textarea-wrapper textarea')).toHaveValue('QA212 draft must survive')
  expect(downloads).toBe(2)
})

test('QA212 real remixd search Replace and Undo persist exact disk bytes and protect external edits', async ({ page }) => {
  const fixture = process.env.TRONIDE_REMIXD_FIXTURE
  test.skip(!fixture, 'Requires this task’s real loopback remixd fixture')
  const file = path.join(fixture!, 'Search212.txt')
  await fs.writeFile(file, 'QA212_NEEDLE first\nQA212_NEEDLE second\n')
  page.on('dialog', dialog => dialog.accept())
  await gotoHome(page)
  await ensureSidePanel(page, 'pluginManager', '[data-id=pluginManagerComponentSearchInput]')
  await page.locator('[data-id=pluginManagerComponentActivateButtonremixd]').click()
  await page.locator('[data-id=modalDialogContainer] #modal-footer-ok').click()
  await expect(page.locator('[data-id=modalDialogContainer]')).toBeHidden({ timeout: 30000 })
  await ensureSidePanel(page, 'filePanel', '[data-id=workspacesSelect]')
  await expect(page.locator('[data-id=workspacesSelect]')).toHaveValue(' - connect to localhost - ')
  await expect(page.locator('[data-path="Search212.txt"]').first()).toBeVisible()
  await ensureSidePanel(page, 'globalSearch', '[data-id=globalSearchInput]')
  await page.locator('[data-id=globalSearchInclude]').fill('Search212.txt')
  await page.locator('[data-id=globalSearchInput]').fill('QA212_NEEDLE')
  await expect(page.locator('[data-id=globalSearchMeta]')).toContainText('2 results')
  await page.locator('[data-id=globalSearchToggleReplace]').click()
  await page.locator('[data-id=globalSearchReplaceInput]').fill('QA212_CHANGED')
  await expect(page.locator('[data-id=globalSearchApplyReplace]')).toBeEnabled()
  await page.locator('[data-id=globalSearchApplyReplace]').click()
  await expect.poll(() => fs.readFile(file, 'utf8')).toBe('QA212_CHANGED first\nQA212_CHANGED second\n')
  await page.locator('[data-id=globalSearchUndoReplace]').click()
  await expect.poll(() => fs.readFile(file, 'utf8')).toBe('QA212_NEEDLE first\nQA212_NEEDLE second\n')
  await expect(page.locator('[data-id=globalSearchApplyReplace]')).toBeEnabled()
  await fs.writeFile(file, 'external later edit')
  await page.locator('[data-id=globalSearchApplyReplace]').click()
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('No files changed')
  expect(await fs.readFile(file, 'utf8')).toBe('external later edit')
})

test('QA212 an editor breakpoint set before Debug is loaded into the real VM trace', async ({ page }) => {
  await gotoHome(page)
  await createFile(page, 'Breakpoint212.sol')
  await setEditorText(page, '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Breakpoint212 {\n  uint public value;\n  constructor() {\n    value = 1;\n    value = 2;\n    value = 3;\n  }\n}')
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('Breakpoint212', { timeout: 45000 })
  await ensureSidePanel(page, 'udapp', '#runTabView')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await page.getByRole('button', { name: 'Deploy', exact: true }).click()
  await expect(page.locator('.instance').filter({ hasText: 'Breakpoint212 at' })).toBeVisible({ timeout: 45000 })
  await page.locator('#input .ace_gutter-cell').filter({ hasText: /^8$/ }).click({ position: { x: 10, y: 7 } })
  await expect(page.locator('#input .ace_gutter-cell.ace_breakpoint').filter({ hasText: /^8$/ })).toBeVisible()
  await page.locator('[data-shared=txLoggerDebugButton]').last().click()
  await expect(page.locator('[data-id=stepdetail]')).toContainText('vm trace step:', { timeout: 60000 })
  const slider = page.locator('#slider')
  expect(Number(await slider.inputValue())).toBeGreaterThan(0)
  expect(Number(await slider.inputValue())).toBeLessThan(Number(await slider.getAttribute('max')))
  await expect(page.locator('#input .ace_marker-layer .highlightLine7')).toBeVisible()
})
