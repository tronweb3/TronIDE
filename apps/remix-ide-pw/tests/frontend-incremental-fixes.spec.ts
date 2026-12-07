import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources, createFile, setEditorText, saveCurrentFile, readSavedFile, getEditorText } from './helpers'

const language = '[data-id="headerInterfaceLanguage"]'
async function start (page: Page) {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
}
async function file (page: Page, name: string, content: string) {
  await createFile(page, name)
  await setEditorText(page, content)
  await saveCurrentFile(page, name, content)
}
async function preview (page: Page) {
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await page.locator('[data-id="globalSearchInput"]').fill('QA_guard')
  await page.locator('[data-id="globalSearchToggleReplace"]').click()
  await page.locator('[data-id="globalSearchReplaceInput"]').fill('QA_new')
  await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeEnabled()
}
async function apply (page: Page) {
  page.once('dialog', dialog => dialog.accept())
  await page.locator('[data-id="globalSearchApplyReplace"]').click()
}

test('TFB-01: a stale preview and Undo cannot overwrite later saved editor changes', { tag: '@gate' }, async ({ page }) => {
  await start(page)
  await file(page, 'Guard.js', '// QA_guard')
  await preview(page)
  const newer = '// QA_guard\n// saved after preview'
  await setEditorText(page, newer)
  await saveCurrentFile(page, 'Guard.js', newer)
  await apply(page)
  await expect(page.locator('[data-id="globalSearchReplaceNotice"]')).toContainText('No files changed')
  expect(await readSavedFile(page, 'Guard.js')).toBe(newer)
  await page.locator('[data-id="globalSearchRefresh"]').click()
  await expect(page.locator('[data-id="globalSearchApplyReplace"]')).toBeEnabled()
  await apply(page)
  const changed = newer.replace('QA_guard', 'QA_new')
  await expect.poll(() => readSavedFile(page, 'Guard.js')).toBe(changed)
  expect(await getEditorText(page)).toBe(changed)
  const latest = changed + '\n// saved after replacement'
  await setEditorText(page, latest)
  await saveCurrentFile(page, 'Guard.js', latest)
  await page.locator('[data-id="globalSearchUndoReplace"]').click()
  await expect(page.locator('[data-id="globalSearchReplaceNotice"]')).toContainText('Undo did not overwrite your later edits')
  expect(await readSavedFile(page, 'Guard.js')).toBe(latest)
  await page.locator(language).selectOption('zh-CN')
  await expect(page.locator('[data-id="globalSearchReplaceNotice"]')).toContainText('撤销未覆盖后续编辑')
  expect(await getEditorText(page)).toBe(latest)
})

test('TFB-02: a second-file storage failure keeps Undo for the first changed file', { tag: '@gate' }, async ({ page }) => {
  await start(page)
  await file(page, 'A.js', '// QA_guard A')
  await file(page, 'B.js', '// QA_guard B')
  await preview(page)
  // Fault injection at the storage boundary, not a mocked Search implementation.
  await page.evaluate(() => {
    const fs = (window as any).remixFileSystem
    const write = fs.writeFileSync.bind(fs)
    fs.writeFileSync = (path: string, content: string, ...args: any[]) => {
      if (path.endsWith('/B.js') && String(content).includes('QA_new')) {
        fs.writeFileSync = write
        throw new Error('QA synthetic write failure')
      }
      return write(path, content, ...args)
    }
  })
  await apply(page)
  await expect(page.locator('[data-id="globalSearchReplaceNotice"]')).toContainText('1 files changed')
  expect(await readSavedFile(page, 'A.js')).toBe('// QA_new A')
  expect(await readSavedFile(page, 'B.js')).toBe('// QA_guard B')
  await expect(page.locator('[data-id="globalSearchUndoReplace"]')).toBeEnabled()
  await page.locator('[data-id="globalSearchUndoReplace"]').click()
  await expect.poll(() => readSavedFile(page, 'A.js')).toBe('// QA_guard A')
  expect(await readSavedFile(page, 'B.js')).toBe('// QA_guard B')
  await expect(page.locator('[data-id="globalSearchUndoReplace"]')).toBeDisabled()
})

test('TFB-03: native Enter activates the body action and inserts textarea newlines without confirming', { tag: '@gate' }, async ({ page }) => {
  const browserify = require('browserify')
  const bundler = browserify(require('path').join(__dirname, 'fixtures/legacy-modal.cjs'), { standalone: 'modalFixture' })
  const bundle = await new Promise<string>((resolve, reject) => bundler.bundle((error, buffer) => error ? reject(error) : resolve(buffer.toString())))
  await page.goto('about:blank')
  await page.addScriptTag({ content: bundle })
  await page.evaluate(() => {
    const { modal, html } = (window as any).modalFixture
    ;(window as any).counts = { confirm: 0, link: 0, button: 0 }
    modal('Deployment confirmation', html`<div><a id="doc" href="#docs" onclick=${(event) => { event.preventDefault(); (window as any).counts.link++ }}>Docs</a><button id="body-action" type="button" onclick=${() => (window as any).counts.button++}>Set</button><textarea id="multiline"></textarea><input id="single-line"></div>`, { label: 'Force Send', fn: () => (window as any).counts.confirm++ })
  })
  await expect(page.locator('#doc')).toBeFocused()
  await page.keyboard.press('Enter')
  await page.locator('#body-action').focus()
  await page.keyboard.press('Enter')
  await page.locator('#multiline').fill('first')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('second')
  await expect(page.locator('#multiline')).toHaveValue('first\nsecond')
  expect(await page.evaluate(() => (window as any).counts)).toEqual({ confirm: 0, link: 1, button: 1 })
  await page.locator('#single-line').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#modal-dialog')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).counts.confirm)).toBe(1)
})

test('TFB-04: a worker that never starts reports an error, and disabling regex recovers', { tag: '@gate' }, async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    ;(window as any).Worker = class extends NativeWorker {
      set onmessage (handler) {
        super.onmessage = handler && ((event) => {
          // Suppress only Search's readiness handshake; keep real worker load,
          // CSP and the compiler worker's unrelated protocol intact.
          if (event.data?.type !== 'ready') handler.call(this, event)
        })
      }
      get onmessage () { return super.onmessage }
    }
  })
  await start(page)
  await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
  await page.locator('[data-id="globalSearchInput"]').fill('contract')
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
  await page.locator('button[title="Use Regular Expression"]').click()
  await expect(page.locator('[data-id="globalSearchRetry"]')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('[data-id="globalSearchPanel"]')).toContainText('within 10 seconds')
  await expect(page.locator('[data-id="globalSearchMeta"]')).toHaveText('Search stopped.')
  await expect(page.locator('[data-id="globalSearchResultItem"]')).toHaveCount(0)
  await page.locator(language).selectOption('zh-TW')
  await expect(page.locator('[data-id="globalSearchPanel"]')).toContainText('10 秒內載入')
  await page.locator('[data-id="globalSearchDisableRegex"]').click()
  await expect(page.locator('[data-id="globalSearchResultItem"]').first()).toBeVisible()
})

test('TFB-05: plugin filtering matches displayed Chinese names and stable English aliases', { tag: '@gate' }, async ({ page }) => {
  await start(page)
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  const input = page.locator('[data-id="pluginManagerComponentSearchInput"]')
  const card = page.locator('#remixPluginManagerListItem_contractVerification')
  for (const [locale, name] of [['zh-CN', '合约验证'], ['zh-TW', '合約驗證']]) {
    await page.locator(language).selectOption(locale)
    await input.fill(name)
    await expect(card).toBeVisible()
    await page.locator(language).selectOption('en')
    await expect(card).toHaveCount(0)
    await expect(input).toHaveValue(name)
    await page.locator(language).selectOption(locale)
    await expect(card).toBeVisible()
    await input.fill('Contract Verification')
    await expect(card).toBeVisible()
  }
})

test('TFB-06/07: dynamic compile errors and locked-tab startup copy track locale without retrying', { tag: '@gate' }, async ({ page, context }) => {
  await start(page)
  await file(page, 'NotSolidity.txt', 'Settings {file}')
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  const activate = page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]')
  if (await activate.count()) await activate.click()
  await page.locator('#icon-panel div[plugin="contractVerification"]').click()
  await page.getByRole('button', { name: 'Compile current .sol', exact: true }).click()
  const status = page.locator('[data-id="contractVerificationStatusResult"]')
  await expect(status).toContainText('The current file is not Solidity: NotSolidity.txt')
  const locked = await context.newPage()
  await locked.goto('/', { waitUntil: 'domcontentloaded' })
  const retry = locked.locator('[data-id="workspaceStorageRetry"]')
  await expect(retry).toBeVisible({ timeout: 30_000 })
  for (const [locale, word, retryText] of [['zh-CN', '当前文件不是 Solidity 文件', '重试'], ['zh-TW', '目前檔案不是 Solidity 檔案', '重試'], ['en', 'The current file is not Solidity', 'Retry']]) {
    await page.locator(language).selectOption(locale)
    await expect(status).toContainText(word)
    await expect(status).toContainText('NotSolidity.txt')
    await expect(retry).toHaveText(retryText)
    await expect(locked.locator('html')).toHaveAttribute('lang', locale)
    await expect(locked.locator('#icon-panel')).toHaveCount(0)
  }
  await page.close()
  await retry.click()
  await expect(locked.locator('#verticalIconsKindgitPanel')).toBeVisible({ timeout: 30_000 })
  await locked.close()
})
