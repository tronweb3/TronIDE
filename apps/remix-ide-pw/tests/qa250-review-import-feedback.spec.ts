import { test, expect, Page, Route } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler } from './helpers'

const source = 'pragma solidity ^0.8.0;\nimport "@qa-context/Dep.sol"; // ORIGINAL_SOURCE_MARKER\ncontract ReviewContext is Dep {}'
const dependency = 'pragma solidity ^0.8.0; contract Dep {}'
async function savedFiles (page: Page) {
  return page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const result = {}
    const walk = path => {
      for (const name of fs.readdirSync(path)) {
        const file = path + '/' + name
        if (fs.statSync(file).isDirectory()) walk(file)
        else result[file] = String(fs.readFileSync(file, 'utf8'))
      }
    }
    walk('/.workspaces/default_workspace')
    return result
  })
}

for (const [locale, expected] of [
  ['en', 'The workspace changed before the imported dependency could be read.'],
  ['zh-CN', '读取导入依赖前工作区已更改，请重新编译。'],
  ['zh-TW', '讀取匯入相依項目前工作區已變更，請重新編譯。']
]) {
  test(`QA250 #64 ${locale} leaving Review during import gives localized context feedback and an explicit retry recovers`, { tag: '@gate' }, async ({ page }, info) => {
    let held: Route | undefined; let requests = 0
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route('https://unpkg.com/@qa-context/Dep.sol', route => { requests++; held = route })
    await gotoHome(page); await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'ReviewContext.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemReviewContext.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await useBuiltinCompiler(page)
    if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
    const toggle = page.locator('[data-id="aiReviewModeToggle"]')
    if (!await toggle.isVisible()) await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
    await toggle.check(); await expect(toggle).toBeChecked()
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    const before = await savedFiles(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect.poll(() => requests).toBe(1)
    // The first exit may load the save verifier asynchronously; wait for the
    // controlled checkbox to reflect that completed public transition.
    await toggle.click(); await expect(toggle).not.toBeChecked()
    await held!.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: dependency })
    const diagnostic = page.locator('[data-id="rendererSource"]').filter({ hasText: expected })
    await expect(diagnostic).toBeVisible()
    expect(await savedFiles(page)).toEqual(before)
    await expect(page.locator('[data-id="compiledContracts"]')).toHaveCount(0)
    await info.attach('context-error', { body: JSON.stringify({ locale, requests, text: await diagnostic.textContent() }), contentType: 'application/json' })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('ReviewContext', { timeout: 30000 })
    const root = '/.workspaces/default_workspace/'
    const added = ['.deps/npm/@qa-context/Dep.sol', 'artifacts/ReviewContext.json', 'artifacts/ReviewContext_metadata.json'].map(path => root + path)
    // A normal writable compilation also generates its two default artifacts.
    // Wait for those asynchronous writes rather than mistaking them for a late
    // write from the failed Review import (whose tree was checked above).
    await expect.poll(async () => Object.keys(await savedFiles(page)).sort()).toEqual([...Object.keys(before), ...added].sort())
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    const after = await savedFiles(page)
    for (const [file, content] of Object.entries(before)) expect(after[file]).toBe(content)
    expect(after[root + '.deps/npm/@qa-context/Dep.sol']).toBe(dependency)
    expect(JSON.parse(after[root + 'artifacts/ReviewContext_metadata.json']).settings.compilationTarget).toEqual({ 'ReviewContext.sol': 'ReviewContext' })
    expect(JSON.parse(after[root + 'artifacts/ReviewContext.json']).data.bytecode.object).toMatch(/^[a-f0-9]+$/i)
    expect(requests).toBe(1)
  })
}
