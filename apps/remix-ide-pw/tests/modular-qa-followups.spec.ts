import { test, expect, Page } from '@playwright/test'
import { gotoHome, createFile, setEditorText, readSavedFile, blockCompilerSources, ensureFilePanel, useBuiltinCompiler } from './helpers'

async function start (page: Page, compiler = false) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  if (!compiler) await blockCompilerSources(page)
  await gotoHome(page)
  if (await page.locator('.textarea-wrapper textarea').isVisible()) await page.locator('[data-id="headerToggleAiPanel"]').click()
}
async function file (page: Page, name: string, text: string) {
  await createFile(page, name)
  await setEditorText(page, text)
  await page.keyboard.press('Control+S')
  await expect.poll(() => readSavedFile(page, name)).toBe(text)
}
async function search (page: Page, query: string, replacement?: string, regex = false) {
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  if (regex) await page.getByRole('button', { name: 'Use Regular Expression', exact: true }).click()
  await page.locator('[data-id="globalSearchInput"]').fill(query)
  if (replacement !== undefined) {
    await page.locator('[data-id="globalSearchToggleReplace"]').click()
    await page.locator('[data-id="globalSearchReplaceInput"]').fill(replacement)
  }
}
async function apply (page: Page) {
  await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeEnabled()
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-id="globalSearchApplyReplace"]').click()
}

test('QA-SR-01: truncated preview cannot modify unreviewed matches', async ({ page }) => {
  await start(page)
  const original = Array(1100).fill('// qa_many').join('\n')
  await file(page, 'Many.js', original)
  await search(page, 'qa_many', 'qa_new')
  await expect(page.locator('[data-id="globalSearchReplaceMeta"]')).toContainText('1000 matches')
  await expect(page.locator('[data-id="globalSearchReplaceIncomplete"]')).toContainText('search is incomplete')
  await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeDisabled()
  for (const [locale, warning] of [['zh-CN', '搜索尚未完成'], ['zh-TW', '搜尋尚未完成']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(page.locator('[data-id="globalSearchReplaceIncomplete"]')).toContainText(warning)
    await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeDisabled()
    await expect(page.locator('[data-id="globalSearchInput"]')).toHaveValue('qa_many')
    await expect(page.locator('[data-id="globalSearchReplaceInput"]')).toHaveValue('qa_new')
  }
  expect(await readSavedFile(page, 'Many.js')).toBe(original)
})

test('QA-SR-02: exactly 1000 matches can be replaced and undone', async ({ page }) => {
  await start(page)
  const original = Array(1000).fill('// qa_exact').join('\n')
  await file(page, 'Exact.js', original)
  await search(page, 'qa_exact', 'qa_new')
  await apply(page)
  await expect.poll(() => readSavedFile(page, 'Exact.js')).toBe(original.split('qa_exact').join('qa_new'))
  await expect(page.locator('[data-id="globalSearchUndoReplace"]')).toBeEnabled()
  await page.locator('[data-id="globalSearchUndoReplace"]').click()
  await expect.poll(() => readSavedFile(page, 'Exact.js')).toBe(original)
})

test('QA-SR-03: line anchors replace matching lines and preserve captures', async ({ page }) => {
  await start(page)
  await file(page, 'Anchor.js', 'FIRST\nqa_anchor\nqa_anchor\nLAST\n')
  await search(page, '^qa_(anchor)', 'new_$1', true)
  await expect(page.locator('[data-id="globalSearchReplaceMeta"]')).toContainText('2 matches')
  await apply(page)
  await expect.poll(() => readSavedFile(page, 'Anchor.js')).toBe('FIRST\nnew_anchor\nnew_anchor\nLAST\n')
})

test('QA-SR-04: surrounding spaces remain literal in search and replacement', async ({ page }) => {
  await start(page)
  await file(page, 'Space.js', '// qa_space\n// xqa_spacex\n// qa_space tail')
  await search(page, ' qa_space ', ' changed ')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText('1 results')
  await apply(page)
  await expect.poll(() => readSavedFile(page, 'Space.js')).toBe('// qa_space\n// xqa_spacex\n// changed tail')
})

test('QA-SR-05: dollar replacement is literal when regex is off', async ({ page }) => {
  await start(page)
  await file(page, 'Dollar.js', '// İ qa_dollar')
  await search(page, 'qa_dollar', '$&')
  await apply(page)
  await expect.poll(() => readSavedFile(page, 'Dollar.js')).toBe('// İ $&')
})

test('QA-SR-06: regex timeout preserves responsiveness and terminates its worker', async ({ page }) => {
  await start(page)
  await file(page, 'Regex.js', 'a'.repeat(29) + '!')
  let started = 0
  let closed = 0
  page.on('worker', worker => { started++; worker.on('close', () => closed++) })
  await page.evaluate(() => {
    const w = window as any
    let last = performance.now()
    w.qaMaxGap = 0
    w.qaTimer = setInterval(() => { const now = performance.now(); w.qaMaxGap = Math.max(w.qaMaxGap, now - last); last = now }, 25)
  })
  await search(page, '^(a+)+$', undefined, true)
  await expect(page.getByText(/Regular expression search exceeded/)).toBeVisible({ timeout: 8_000 })
  const gap = await page.evaluate(() => { clearInterval((window as any).qaTimer); return (window as any).qaMaxGap })
  expect(gap).toBeLessThan(750)
  expect(started).toBeGreaterThan(0)
  await expect.poll(() => closed).toBe(started)
  await page.locator('[data-id="globalSearchInput"]').fill('a+')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText('1 results')
})

test('QA-SR-07: cancelling regex work discards late responses', async ({ page }) => {
  await start(page)
  await file(page, 'Cancel.js', 'a'.repeat(29) + '!')
  await search(page, '^(a+)+$', undefined, true)
  const cancel = page.locator('[data-id="globalSearchCancel"]')
  await expect(cancel).toBeVisible()
  await cancel.click()
  await expect(cancel).toHaveCount(0)
  await page.locator('[data-id="globalSearchInput"]').fill('^a+')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText('1 results')
  await expect(page.getByText(/Regular expression search exceeded/)).toHaveCount(0)
})

test('QA-SR-08: blocked Worker fails closed instead of freezing the UI', async ({ page }) => {
  await page.addInitScript(() => { (window as any).Worker = class { constructor () { throw new Error('blocked by policy fixture') } } })
  await start(page)
  await file(page, 'Blocked.js', 'a'.repeat(29) + '!')
  await search(page, '^(a+)+$', 'x', true)
  await expect(page.getByText(/Regular expression search is unavailable/)).toBeVisible()
  await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeDisabled()
})

test('QA-SR-09: zero-width regex matches do not create unreviewed insertions', async ({ page }) => {
  await start(page)
  await file(page, 'Zero.js', 'a\nz')
  await search(page, 'a|$', 'x', true)
  await page.locator('[data-id="globalSearchInclude"]').fill('Zero.js')
  // Zero-width matches are supported, but every insertion must be previewed
  // and the saved file must remain untouched until the user applies it.
  await expect(page.locator('[data-id="globalSearchReplaceMeta"]')).toContainText('3 matches in 1 files')
  await expect(page.locator('[data-id="globalSearchReplacementDiff"]')).toHaveText(['− a + xx', '− z + zx'])
  expect(await readSavedFile(page, 'Zero.js')).toBe('a\nz')
  await apply(page)
  await expect.poll(() => readSavedFile(page, 'Zero.js')).toBe('xx\nzx')
  await expect(page.locator('[data-id="globalSearchUndoReplace"]')).toBeEnabled()
  await page.locator('[data-id="globalSearchUndoReplace"]').click()
  await expect.poll(() => readSavedFile(page, 'Zero.js')).toBe('a\nz')
})

test('QA-SR-10: confirmed replacements and Undo cover both files completely', async ({ page }) => {
  await start(page)
  const original = Array(500).fill('// qa_multi').join('\n')
  await file(page, 'MultiA.js', original)
  await file(page, 'MultiB.js', original)
  await search(page, 'qa_multi', 'qa_changed')
  await expect(page.locator('[data-id="globalSearchReplaceMeta"]')).toContainText('1000 matches in 2 files')
  await apply(page)
  for (const name of ['MultiA.js', 'MultiB.js']) {
    await expect.poll(() => readSavedFile(page, name)).toBe(original.split('qa_multi').join('qa_changed'))
  }
  await expect(page.locator('[data-id="globalSearchUndoReplace"]')).toBeEnabled()
  await page.locator('[data-id="globalSearchUndoReplace"]').click()
  for (const name of ['MultiA.js', 'MultiB.js']) await expect.poll(() => readSavedFile(page, name)).toBe(original)
})

test('QA-SR-11: slow worker loading does not consume a valid regex execution budget', async ({ page }) => {
  await start(page)
  await file(page, 'ColdWorker.js', '// qa_boot\n// qa_boot')
  const delayedUrls: string[] = []
  await page.evaluate(() => {
    const NativeWorker = window.Worker
    const w = window as any
    w.qaRequestedWorkerUrls = []
    w.Worker = class extends NativeWorker {
      constructor (scriptURL: string | URL, options?: WorkerOptions) {
        w.qaRequestedWorkerUrls.push(new URL(String(scriptURL), window.location.href).href)
        super(scriptURL, options)
      }
    }
  })
  // A dedicated worker's initial script is owned by the browser context, not
  // necessarily the page router. Match emitted hashed chunks, then verify that
  // the delayed URL really belongs to the search Worker (not another chunk).
  await page.context().route(/\/\d+\.[a-f0-9]+\.js(?:\?.*)?$/, async route => {
    delayedUrls.push(route.request().url())
    await new Promise(resolve => setTimeout(resolve, 2200))
    await route.continue().catch(() => {}) // cancellation may release the request
  })
  await search(page, '^// qa_boot', undefined, true)
  await expect.poll(async () => {
    const urls = await page.evaluate(() => (window as any).qaRequestedWorkerUrls as string[])
    return delayedUrls.some(url => urls.includes(url))
  }).toBe(true)
  await expect(page.locator('[data-id="globalSearchMeta"]')).toContainText('2 results', { timeout: 15_000 })
  await expect(page.getByText(/Regular expression search exceeded/)).toHaveCount(0)
})

const CODE = 'contract Demo {\n  uint public value = 1;\n}\n'
async function aiAnswer (page: Page) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await page.route('https://api.bankofai.io/v1/messages', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'qa', type: 'message', role: 'assistant', model: 'qa', content: [{ type: 'text', text: '| Check | Result |\n| --- | --- |\n| Compile | PASS |\n| Deploy | FAIL |\n\n[QA docs](https://developers.tron.network/)\n\n[unsafe](javascript:alert(1))\n\n```solidity\n' + CODE + '```' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) }))
  await gotoHome(page)
  await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-not-a-secret')
  await page.locator('.textarea-wrapper textarea').fill('Show QA output')
  await page.locator('.textarea-wrapper textarea').press('Enter')
  await expect(page.locator('.code-highlight-wrap pre')).toBeVisible()
  return page.locator('.code-highlight-wrap').last()
}

test('QA-AI-01: tables render, external links preserve IDE, and code copies cleanly', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const answer = await aiAnswer(page)
  await expect(answer.locator('table')).toHaveCount(1)
  await expect(answer.locator('thead')).toContainText('Check')
  await expect(answer.locator('tbody tr')).toHaveCount(2)
  await expect(answer.locator('a[href^="javascript:"]')).toHaveCount(0)
  await answer.getByRole('button', { name: 'Copy code', exact: true }).click()
  await expect(answer.getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE)
  await expect(answer.getByRole('link', { name: 'QA docs', exact: true })).toHaveAttribute('target', '_blank')
  await expect(answer.getByRole('link', { name: 'QA docs', exact: true })).toHaveAttribute('rel', 'noopener noreferrer')
  await context.route('https://developers.tron.network/', route => route.fulfill({ body: 'Controlled QA docs destination', contentType: 'text/html' }))
  const original = page.url()
  const opened = context.waitForEvent('page')
  await answer.getByRole('link', { name: 'QA docs', exact: true }).click()
  const docs = await opened
  await expect(docs).toHaveURL('https://developers.tron.network/')
  expect(page.url()).toBe(original)
  await expect(page.locator('[data-id="aiApiKeyInput"]')).not.toHaveValue('')
  await docs.close()
  await page.setViewportSize({ width: 390, height: 844 })
  const table = answer.locator('.ai-markdown-table')
  expect(await table.evaluate(el => getComputedStyle(el).overflowX)).toBe('auto')
})

test('QA-AI-02: denied clipboard access produces feedback without losing code', async ({ page }) => {
  const answer = await aiAnswer(page)
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('NotAllowedError') } } }) })
  await answer.getByRole('button', { name: 'Copy code', exact: true }).click()
  await expect(answer.getByRole('status')).toContainText('Copy failed')
  await expect(answer.locator('pre')).toHaveText(CODE)
})

async function workspace (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator('[data-id="workspaceCreate"]').click()
  await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(name)
  await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
}

test('QA-CV-01: changing workspace prompts compilation, not a nonexistent source failure', async ({ page }) => {
  await start(page, true)
  const initialStorage = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await initialStorage.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await initialStorage.click()
  await page.locator('#icon-panel div[plugin="solidity"]').click()
  await useBuiltinCompiler(page)
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
  await page.locator('#icon-panel div[plugin="contractVerification"]').click()
  await workspace(page, 'qa-fresh')
  const storage = page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')
  if (!await storage.isVisible()) await page.locator('[data-id="treeViewLitreeViewItemcontracts"]').click()
  await storage.click()
  await page.locator('#icon-panel div[plugin="contractVerification"]').click()
  const hint = page.locator('[data-id="contractVerificationCompileHint"]')
  await expect(hint).toContainText('No compiled artifact is available for this workspace')
  await expect(hint).not.toContainText('Fix the source')
  await expect(page.locator('[data-id="contractVerificationFlatten"]')).toBeDisabled()
  for (const [locale, message] of [['zh-CN', '此工作区暂无编译产物'], ['zh-TW', '此工作區尚無編譯產物']]) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    await expect(hint).toContainText(message)
    await expect(page.locator('[data-id="contractVerificationFlatten"]')).toBeDisabled()
  }
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
  await page.locator('[data-id="contractVerificationCompileCurrent"]').click()
  await expect(page.locator('[data-id="contractVerificationContractSelect"]')).toBeEnabled({ timeout: 30_000 })
})

test('QA-BACKUP-01: exported filename identifies workspace and UTC time', async ({ page }) => {
  await start(page)
  const names = []
  for (const name of ['qa-backup-one', 'qa-backup-two']) {
    await workspace(page, name)
    await page.getByRole('button', { name: 'Home', exact: true }).first().click()
    if (!await page.locator('[data-id="landingGitPrepare"]').isVisible()) await page.locator('[data-id="landingAdvancedToolsToggle"]').click()
    const pending = page.waitForEvent('download')
    await page.locator('[data-id="landingGitPrepare"]').click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(new RegExp('^tronideBackup-' + name + '-\\d{8}T\\d{9}Z\\.zip$'))
    names.push(download.suggestedFilename())
  }
  expect(names[0]).not.toBe(names[1])
})
