import { test, expect, Page } from '@playwright/test'
import { gotoHome, ensureSidePanel, blockCompilerSources, readSavedFile, toolResultSummary } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
const marker = 'QA260_OWNED_LIBRARY'
const owned = ['contracts/lib/QaLib.sol', 'src/lib/Utils.sol', 'contracts/deep/lib/Owned.sol']
async function seed (page: Page) {
  await blockCompilerSources(page); await gotoHome(page)
  const workspace = await page.locator('#workspacesSelect').inputValue()
  await page.evaluate(({ workspace, owned, marker }) => {
    const fs = (window as any).remixFileSystem; const root = '.workspaces/' + workspace
    const write = (path: string) => {
      const parts = path.split('/'); parts.pop(); let dir = root
      for (const part of parts) { dir += '/' + part; if (!fs.existsSync(dir)) fs.mkdirSync(dir) }
      fs.writeFileSync(root + '/' + path, '// ' + marker)
    }
    for (const path of owned) write(path)
    for (let n = 0; n < 250; n++) write('lib/dependency/' + n + '.sol')
  }, { workspace, owned, marker })
}
test('QA260 default manual search, replace and Undo retain nested owned libraries but not root dependencies', { tag: '@gate' }, async ({ page }) => {
  await seed(page)
  await ensureSidePanel(page, 'globalSearch', '[data-id=globalSearchInput]')
  await page.locator('[data-id=globalSearchInput]').fill(marker)
  await expect(page.locator('[data-id=globalSearchMeta]')).toContainText('3 results')
  for (const path of owned) await expect(page.locator('[data-id=globalSearchPanel]')).toContainText(path)
  await expect(page.locator('[data-id=globalSearchPanel]')).not.toContainText('lib/dependency')
  await page.locator('[data-id=globalSearchToggleReplace]').click()
  await page.locator('[data-id=globalSearchReplaceInput]').fill('QA260_REPLACED')
  await expect(page.locator('[data-id=globalSearchReplaceMeta]')).toContainText('3 matches in 3 files')
  page.on('dialog', dialog => dialog.accept())
  await page.locator('[data-id=globalSearchApplyReplace]').click()
  for (const path of owned) await expect.poll(() => readSavedFile(page, path)).toBe('// QA260_REPLACED')
  expect(await readSavedFile(page, 'lib/dependency/0.sol')).toBe('// ' + marker)
  await page.locator('[data-id=globalSearchUndoReplace]').click()
  for (const path of owned) await expect.poll(() => readSavedFile(page, path)).toBe('// ' + marker)
  await page.locator('[data-id=globalSearchExclude]').fill('**/lib/**')
  await expect(page.locator('[data-id=globalSearchMeta]')).toContainText('0 results')
  await page.locator('[data-id=globalSearchExclude]').fill('')
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('contracts/lib/QaLib.sol')
  await expect(page.locator('[data-id=globalSearchPanel]')).toContainText('lib/dependency')
})
test('QA260 actual AI search_workspace includes owned lib source and excludes root dependency noise', { tag: '@gate' }, async ({ page }, info) => {
  await seed(page)
  const gateway = 'https://qa260-search.invalid'
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
  await page.locator('[data-id=aiBaseUrlInput]').fill(gateway)
  await page.locator('[data-id=aiApiKeyInput]').fill('synthetic-no-paid-key')
  await page.locator('[data-id=aiWorkspaceActionsToggle]').check()
  await page.locator('[data-id=aiStreamingToggle]').uncheck()
  await verifySyntheticToolCapabilities(page, gateway)
  let turn = 0; const results: string[] = []
  await page.route(gateway + '/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    for (const block of body.messages.at(-1)?.content || []) if (block.type === 'tool_result') results.push(toolResultSummary(block.content))
    const search = turn++ === 0
    const content = search ? [{ type: 'tool_use', id: 'search-owned', name: 'search_workspace', input: { query: marker } }] : [{ type: 'text', text: 'QA260-SEARCH-DONE' }]
    return route.fulfill({ headers, contentType: 'application/json', body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: search ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
  })
  await page.locator('.textarea-wrapper textarea').fill('Search the current workspace for ' + marker)
  await page.locator('[data-id=aiSendButton]').click()
  await expect(page.locator('.chat-content-wrapper')).toContainText('QA260-SEARCH-DONE', { timeout: 30000 })
  await info.attach('actual-tool-results', { body: JSON.stringify(results), contentType: 'application/json' })
  expect(results).toHaveLength(1)
  for (const path of owned) expect(results[0]).toContain(path)
  expect(results[0]).not.toContain('lib/dependency')
  for (const path of owned) expect(await readSavedFile(page, path)).toBe('// ' + marker)
})
