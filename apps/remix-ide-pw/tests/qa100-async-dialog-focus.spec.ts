import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel, dismissAnalyticsConsent } from './helpers'

const gitNew = (page: Page) => page.locator('[data-id="gitNewBranch"]')
const pluginConnect = (page: Page) => page.locator('[data-id="pluginManagerComponentPluginSearchButton"]')
async function readyGit (page: Page) {
  await blockCompilerSources(page)
  // Explicit local author prerequisite, not an identity/defaults test.
  await page.addInitScript(() => localStorage.setItem('tronide.git.author', JSON.stringify({ name: 'QA100 Focus', email: 'qa100-focus@example.invalid' })))
  await gotoHome(page)
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  const init = page.locator('[data-id="gitInit"]')
  if (await init.isVisible()) await init.click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
  await page.locator('[data-id="gitCommitMessage"]').fill('QA100 keyboard baseline')
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('QA100 keyboard baseline')
}
async function reloadGit (page: Page) {
  // The commit used the review chunk; reload gives a real cold dialog entry
  // while retaining the actual repository created through public Git controls.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await dismissAnalyticsConsent(page)
  await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
  await expect(gitNew(page)).toBeEnabled()
}
async function readyPlugins (page: Page) {
  await blockCompilerSources(page)
  await gotoHome(page)
  if (!await pluginConnect(page).isVisible()) await page.locator('#icon-panel [plugin="pluginManager"]').click()
}
async function openGitByKeyboard (page: Page) {
  await page.locator('[data-id="gitBranchSelect"]').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(gitNew(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#gitDialogInput')).toBeFocused()
}
async function openPluginByKeyboard (page: Page) {
  await page.locator('[data-id="pluginManagerComponentSearchInput"]').focus()
  await page.keyboard.press('Tab')
  await expect(pluginConnect(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-id="localPluginName"]')).toBeVisible()
}

test('QA100-I09 @gate: Git keyboard dialogs return focus after cold/cached cancellation and still submit', async ({ page }) => {
  await readyGit(page)
  await reloadGit(page)
  for (const invalid of [false, true]) {
    await openGitByKeyboard(page)
    if (invalid) {
      await page.locator('#gitDialogInput').fill('invalid branch name')
      await page.locator('#modal-footer-ok').click()
      await expect(page.locator('[data-id="gitDialogError"]')).not.toBeEmpty()
      await expect(page.locator('#gitDialogInput')).toHaveValue('invalid branch name')
    }
    await page.keyboard.press('Escape')
    await expect(page.locator('#gitDialogInput')).toHaveCount(0)
    await expect(gitNew(page)).toBeFocused()
  }
  await openGitByKeyboard(page)
  await page.locator('#gitDialogInput').fill('qa100/keyboard-created')
  await page.locator('#modal-footer-ok').click()
  await expect(page.locator('[data-id="gitBranchSelect"]')).toHaveValue('qa100/keyboard-created')
  await expect(gitNew(page)).toBeEnabled()
})

test('QA100-I09 @gate: Local Plugin keyboard dialogs return focus cold/cached and still connect', async ({ page }) => {
  const endpoint = 'https://localhost:39119/healthy'
  await page.route(endpoint, route => route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><h1>QA100-FOCUS-PLUGIN</h1><script>addEventListener('message',e=>{const d=e.data;if(d&&d.key==='handshake'&&['request','call'].includes(d.action))parent.postMessage({action:'response',name:d.name,key:d.key,id:d.id,payload:[]},e.origin)})</script>` }))
  await readyPlugins(page)
  for (const invalid of [false, true]) {
    await openPluginByKeyboard(page)
    if (invalid) {
      await page.locator('[data-id="localPluginName"]').fill('qa100FocusPlugin')
      await page.locator('#modal-footer-ok').click()
      await expect(page.locator('#local-plugin-error')).toBeVisible()
    }
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-id="localPluginName"]')).toHaveCount(0)
    await expect(pluginConnect(page)).toBeFocused()
  }
  await openPluginByKeyboard(page)
  await page.locator('[data-id="localPluginName"]').fill('qa100FocusPlugin')
  await page.locator('[data-id="localPluginUrl"]').fill(endpoint)
  await page.locator('#modal-footer-ok').click()
  await expect(page.frameLocator('#plugin-qa100FocusPlugin').getByRole('heading')).toHaveText('QA100-FOCUS-PLUGIN')
  await expect(page.locator('[data-id="pluginManagerComponentDeactivateButtonqa100FocusPlugin"]')).toBeAttached()
})

for (const module of ['git', 'plugin']) {
  test(`QA100-I09 @gate: ${module} loading preserves a newer user focus target`, async ({ page }) => {
    let requested = false
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    if (module === 'git') await readyGit(page)
    // Production lazy chunks carry a content hash; match only this module.
    const chunk = module === 'git' ? /\/git-review-ui(?:\.[a-f0-9]+)?\.js(?:\?.*)?$/ : /\/local-plugin-form(?:\.[a-f0-9]+)?\.js(?:\?.*)?$/
    await page.route(chunk, async route => {
      requested = true
      await held
      await route.continue().catch(() => {})
    })
    try {
      if (module === 'git') await reloadGit(page)
      else await readyPlugins(page)
      const opener = module === 'git' ? gitNew(page) : pluginConnect(page)
      await opener.click()
      await expect.poll(() => requested).toBe(true)
      await expect(opener).toBeDisabled()
      const newerTarget = page.locator('[data-id="headerToggleBottomPanel"]')
      await newerTarget.click()
      await expect(newerTarget).toBeFocused()
      release()
      await expect(page.locator(module === 'git' ? '#gitDialogInput' : '[data-id="localPluginName"]')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('[data-id="modalDialogContainer"]')).toHaveCount(0)
      await expect(newerTarget).toBeFocused()
      await expect(opener).toBeEnabled()
    } finally { release() }
  })
}
