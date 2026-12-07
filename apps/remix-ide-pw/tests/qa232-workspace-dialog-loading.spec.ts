import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel } from './helpers'

test.setTimeout(60000)
const createButton = '[data-id="workspaceCreate"]'
const cancelButton = '[data-id="workspacesModalDialog-modal-footer-cancel-react"]'
const confirmButton = '[data-id="workspacesModalDialog-modal-footer-ok-react"]'

async function setup (page: Page, locale = 'en') {
  await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
  await blockCompilerSources(page)
  await gotoHome(page)
  await ensureFilePanel(page)
}
async function delayLanguage (page: Page) {
  let requested = false
  let release: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/*workspace-template-locales*', async route => {
    requested = true
    await gate
    await route.continue()
  })
  return {
    requested: () => requested,
    release: () => release!(),
    finish: async () => {
      const response = page.waitForResponse(response => response.url().includes('workspace-template-locales'))
      release!()
      await (await response).finished()
      // Allow the script's import continuation to run, not a product latency SLA.
      await page.waitForTimeout(500)
    }
  }
}
async function savedFiles (page: Page) {
  return page.evaluate(async () => {
    const w = window as any
    await w.tronideWorkspaceStorage.whenIdle()
    const fs = w.remixFileSystem
    const files = {}
    const visit = (path: string) => {
      if (fs.statSync(path).isDirectory()) {
        files[path] = null
        for (const child of fs.readdirSync(path)) visit(path + '/' + child)
      } else files[path] = Array.from(fs.readFileSync(path))
    }
    visit('/.workspaces')
    return files
  })
}

for (const locale of ['en', 'zh-CN']) {
  test(`QA232 I-10 @gate: delayed ${locale} create shows busy then supports empty create, rename and delete`, async ({ page }, info) => {
    await setup(page, locale)
    const original = await savedFiles(page)
    const language = await delayLanguage(page)
    try {
      await page.locator(createButton).click()
      await expect.poll(language.requested).toBe(true)
      await expect(page.locator(createButton)).toBeDisabled()
      await expect(page.locator(createButton)).toHaveAttribute('aria-busy', 'true')
      await expect(page.locator(createButton)).toHaveClass(/fa-spinner/)
      await expect(page.locator('#workspaceCreateName')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('loading.png') })
      await language.finish()
      await expect(page.locator('#workspaceCreateName')).toBeVisible()
      await expect(page.locator(createButton)).toBeEnabled()
      if (locale === 'zh-CN') await expect(page.locator('#wsTemplateSelect option[title]').first()).toHaveAttribute('title', '适用于 Nile 或本地 VM 部署的最小存储合约。')
      expect(await savedFiles(page)).toEqual(original)
      await page.locator('#workspaceCreateName').fill('qa232-created')
      await page.locator('#wsTemplateSelect').selectOption('empty')
      await page.locator(confirmButton).click()
      await expect(page.locator('#workspacesSelect')).toHaveValue('qa232-created')
      expect(await page.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces/qa232-created'))).toEqual([])
      await page.locator('[data-id="workspaceRename"]').click()
      await page.locator('#workspaceRenameName').fill('qa232-renamed')
      await page.locator(confirmButton).click()
      await expect(page.locator('#workspacesSelect')).toHaveValue('qa232-renamed')
      await page.locator('[data-id="workspaceDelete"]').click()
      await page.locator(confirmButton).click()
      await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')
      expect(await savedFiles(page)).toEqual(original)
    } finally { language.release() }
  })
}

for (const action of ['workspaceRename', 'workspaceDelete']) {
  test(`QA232 I-10 @gate: delayed create cannot replace newer ${action} or mutate saved files`, async ({ page }, info) => {
    await setup(page)
    const original = await savedFiles(page)
    const language = await delayLanguage(page)
    try {
      await page.locator(createButton).click()
      await expect.poll(language.requested).toBe(true)
      await page.locator(`[data-id="${action}"]`).click()
      if (action === 'workspaceRename') await page.locator('#workspaceRenameName').fill('keep-this-rename-draft')
      await language.finish()
      if (action === 'workspaceRename') await expect(page.locator('#workspaceRenameName')).toHaveValue('keep-this-rename-draft')
      else await expect(page.getByText('Delete workspace?', { exact: true })).toBeVisible()
      await expect(page.locator('#workspaceCreateName')).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('newer-dialog-preserved.png') })
      await page.locator(cancelButton).click()
      await expect(page.locator(createButton)).toBeEnabled()
      expect(await savedFiles(page)).toEqual(original)
    } finally { language.release() }
  })
}

test('QA232 I-10 @gate: canceling a newer dialog does not reopen the old create request', async ({ page }) => {
  await setup(page)
  const original = await savedFiles(page)
  const language = await delayLanguage(page)
  try {
    await page.locator(createButton).click()
    await expect.poll(language.requested).toBe(true)
    await page.locator('[data-id="workspaceRename"]').click()
    await page.locator(cancelButton).click()
    await language.finish()
    await expect(page.locator('#workspaceCreateName')).toHaveCount(0)
    await expect(page.locator('#workspaceRenameName')).toHaveCount(0)
    await expect(page.locator(createButton)).toBeEnabled()
    expect(await savedFiles(page)).toEqual(original)
  } finally { language.release() }
})

test('QA232 I-10 @gate: failed optional language chunk keeps fallback usable and can retry', async ({ page }) => {
  await setup(page)
  const original = await savedFiles(page)
  let attempts = 0
  await page.route('**/*workspace-template-locales*', route => ++attempts === 1 ? route.abort('failed') : route.continue())
  await page.locator(createButton).click()
  await expect(page.locator('#workspaceCreateName')).toBeVisible()
  await expect(page.locator(createButton)).toBeEnabled()
  await page.locator(cancelButton).click()
  await page.locator(createButton).click()
  await expect(page.locator('#workspaceCreateName')).toBeVisible()
  await expect.poll(() => attempts).toBe(2)
  await page.locator(cancelButton).click()
  expect(await savedFiles(page)).toEqual(original)
})
