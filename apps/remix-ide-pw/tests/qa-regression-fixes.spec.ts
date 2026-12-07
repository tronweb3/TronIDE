import { test, expect, Page } from '@playwright/test'
import { ensureFilePanel, gotoHome, treeItem } from './helpers'

async function openGitPanel (page: Page) {
  const panel = page.locator('[data-id="gitPanel"]')
  if (!await panel.isVisible().catch(() => false)) {
    await page.locator('#icon-panel div[plugin="gitPanel"]').click()
    await panel.waitFor({ state: 'visible', timeout: 15_000 })
  }
}

async function runTerminalCommand (page: Page, command: string) {
  // The empty contenteditable span has no box of its own, but the visible CLI
  // wrapper focuses it. Use real keyboard input rather than bypassing Terminal.
  await page.locator('#terminalCli').click()
  await page.keyboard.insertText(JSON.stringify(command))
  await page.keyboard.press('Enter')
}

test.describe('Exploratory QA regression fixes', () => {
  test('TC-QA-006: module surfaces expose valid controls, contrast, image text, and unique ids', { tag: '@gate' }, async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('plugins/permissions'))
    await gotoHome(page)

    const pluginCard = page.locator('[data-id="landingPluginContractVerification"]')
    await expect(pluginCard).not.toHaveAttribute('role', 'button')
    await expect(pluginCard.getByRole('button', { name: 'Open Verification' })).toBeVisible()
    await expect(pluginCard.getByRole('button', { name: /Activate|Deactivate/ })).toBeVisible()

    const missingAlt = await page.locator('img:not([alt])').evaluateAll((images) => images.map((image) => ({ src: (image as HTMLImageElement).src, className: image.className })))
    expect(missingAlt).toEqual([])

    const duplicateIds = await page.evaluate(() => {
      const counts = new Map<string, number>()
      document.querySelectorAll<HTMLElement>('[id]').forEach((element) => counts.set(element.id, (counts.get(element.id) || 0) + 1))
      return [...counts.entries()].filter(([id, count]) => id && count > 1)
    })
    expect(duplicateIds).toEqual([])

    const toolbar = page.getByRole('toolbar', { name: 'Open editor tabs' })
    await expect(toolbar).toBeVisible()
    await expect(toolbar.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-pressed', 'true')

    const apiKey = page.locator('[data-id="aiApiKeyInput"]')
    await expect(apiKey).not.toHaveAttribute('readonly', '')
    await expect(apiKey).toHaveAttribute('autocomplete', 'new-password')
    await apiKey.evaluate((input: HTMLInputElement) => { input.value = 'browser-restored-phantom' })
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
    await expect(apiKey).toHaveValue('')
    await apiKey.fill('sk-user-entered-test-key')
    await expect(apiKey).toHaveValue('sk-user-entered-test-key')

    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    const activate = page.locator('[data-id^="pluginManagerComponentActivateButton"]').first()
    await expect(activate).toBeVisible({ timeout: 15_000 })
    const contrast = await activate.evaluate((button) => {
      const parse = (value: string) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
      const luminance = (rgb: number[]) => {
        const channels = rgb.map((value) => {
          const channel = value / 255
          return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
        })
        return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
      }
      const style = getComputedStyle(button)
      const foreground = luminance(parse(style.color))
      const background = luminance(parse(style.backgroundColor))
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
    })
    expect(contrast).toBeGreaterThanOrEqual(4.5)

    await page.locator('[data-id="pluginManagerPermissionsButton"]').click()
    const permissions = page.getByRole('dialog', { name: 'Plugin Manager Permissions' })
    await expect(permissions).toContainText('No permissions have been requested yet.')
    await expect(permissions.getByRole('button', { name: 'Close' })).toBeVisible()
    await expect(permissions.getByRole('button', { name: 'OK' })).toHaveCount(0)
    await expect(permissions.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
    await permissions.getByRole('button', { name: 'Close' }).click()
  })

  test('TC-QA-001: primary IDE controls expose names and the file tree works from the keyboard', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await ensureFilePanel(page)

    await expect(page.getByRole('button', { name: 'Create New File' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create New Folder' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Load a local file into current workspace' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create workspace from a template' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Rename workspace' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Delete workspace' })).toBeVisible()

    const fileTree = page.locator('[data-id="filePanelFileExplorerTree"]').getByRole('tree').first()
    await expect(fileTree).toBeVisible()
    const contracts = page.locator(treeItem('contracts'))
    await contracts.focus()
    if (await contracts.getAttribute('aria-expanded') === 'true') await contracts.press('ArrowLeft')
    await expect(contracts).toHaveAttribute('aria-expanded', 'false')
    await contracts.press('ArrowRight')
    await expect(contracts).toHaveAttribute('aria-expanded', 'true')
    await expect(contracts).toBeFocused()
    await expect(contracts).toHaveAttribute('tabindex', '0')

    const storage = page.locator(treeItem('contracts/1_Storage.sol'))
    await storage.focus()
    await expect(storage).toBeFocused()
    await storage.press('Enter')
    const storageEditorTab = page.locator('remix-tab[id$="1_Storage.sol"]')
    await expect(storageEditorTab).toBeVisible({ timeout: 15_000 })
    await expect(storageEditorTab.getByRole('button', { name: '1_Storage.sol', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(storageEditorTab.getByRole('button', { name: 'Close 1_Storage.sol' })).toBeVisible()

    await page.getByRole('button', { name: 'Create workspace from a template' }).click()
    const dialog = page.getByRole('dialog', { name: 'Create Workspace' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('textbox', { name: 'Workspace name' })).toBeFocused()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await page.locator('[data-id="verticalIconsKindglobalSearch"]').click()
    await expect(page.getByRole('textbox', { name: 'Search workspace files' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Files to include' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Files to exclude' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Match Case' })).toBeVisible()

    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await expect(page.getByRole('button', { name: 'Add a custom compiler with URL' })).toBeVisible({ timeout: 15_000 })
    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await expect(page.locator('#selectExEnvOptions')).toHaveAccessibleName('Environment')
    await expect(page.locator('#txorigin')).toHaveAccessibleName('Account')
    await expect(page.locator('#gasLimit')).toHaveAccessibleName('Fee limit')
    await expect(page.locator('#value')).toHaveAccessibleName('Value')
    await expect(page.locator('#unit')).toHaveAccessibleName('Value unit')
    await expect(page.locator('#tokenId')).toHaveAttribute('aria-label', 'Token ID')
    await expect(page.locator('#tokenValue')).toHaveAttribute('aria-label', 'Token value')
    await expect(page.locator('#userFeePer')).toHaveAttribute('aria-label', 'User Fee Percentage')
    await expect(page.locator('#originEnergy')).toHaveAttribute('aria-label', 'Origin Energy Limit')
    await expect(page.getByRole('button', { name: 'Create a new account' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign using this account' })).toBeVisible()
    await expect(page.locator('[data-id="aiApiKeyInput"]')).toHaveAccessibleName('Enter your API Key')
    await expect(page.locator('[data-id="aiBaseUrlInput"]')).toHaveAccessibleName(/Request URL/)
  })

  test('TC-QA-002: Git requires a real author and bulk staging leaves generated files unstaged', { tag: '@gate' }, async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('tronide.git.author'))
    await gotoHome(page)
    await openGitPanel(page)

    const init = page.locator('[data-id="gitInit"]')
    if (await init.isVisible().catch(() => false)) {
      // The loading placeholder and the real init action intentionally share
      // one data-id. Wait until loading either resolves to an enabled action
      // or the already-initialized repository replaces the button entirely.
      await page.waitForFunction(() => {
        const button = document.querySelector('[data-id="gitInit"]')
        return !button || !(button as HTMLButtonElement).disabled
      }, undefined, { timeout: 30_000 })
      if (await init.isVisible().catch(() => false)) await init.click()
    }
    await page.locator('[data-id="gitBranchSelect"]').waitFor({ state: 'visible', timeout: 15_000 })

    await expect(page.locator('[data-id="gitAuthorName"]')).toHaveAccessibleName('Author name')
    await expect(page.locator('[data-id="gitAuthorEmail"]')).toHaveAccessibleName('Author email')
    await expect(page.locator('[data-id="gitBranchSelect"]')).toHaveAccessibleName('Current Git branch')
    await expect(page.locator('[data-id="gitAddRemoteUrl"]')).toHaveAccessibleName('Remote repository URL')
    await expect(page.locator('[data-id="gitCloneUrl"]')).toHaveAccessibleName('Repository URL to clone')
    await page.locator('[data-id="gitStageAll"]').click()
    await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible({ timeout: 15_000 })
    await page.locator('[data-id="gitCommitMessage"]').fill('qa baseline')
    await page.locator('[data-id="gitCommit"]').click()
    await expect(page.locator('[data-id="gitStatus"]')).toContainText(/enter a git author name and email/i)

    await page.locator('[data-id="gitAuthorName"]').fill('QA Reviewer')
    await page.locator('[data-id="gitAuthorEmail"]').fill('qa-reviewer@example.com')
    await page.locator('[data-id="gitCommit"]').click()
    await expect(page.locator('[data-id="gitLogEntry"]').filter({ hasText: 'qa baseline' })).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem('tronide.git.author'))).toContain('QA Reviewer')

    const workspace = await page.locator('select[data-id="workspacesSelect"]').inputValue()
    await page.evaluate(({ workspace }) => {
      const fs = (window as any).remixFileSystem
      const base = `.workspaces/${workspace}`
      for (const directory of ['.deps', 'artifacts']) {
        try { fs.mkdirSync(`${base}/${directory}`) } catch (error) { /* already exists */ }
      }
      fs.writeFileSync(`${base}/.deps/Generated.sol`, 'contract Generated {}\n')
      fs.writeFileSync(`${base}/artifacts/Generated.json`, '{"generated":true}\n')
      fs.writeFileSync(`${base}/contracts/QaSource.sol`, 'contract QaSource {}\n')
    }, { workspace })

    // Wait for the File Explorer switch to finish before reopening Git. Under
    // load, checking Git visibility in the same frame can observe the outgoing
    // panel and skip the click that triggers its fresh status snapshot.
    await ensureFilePanel(page)
    await openGitPanel(page)
    await expect(page.locator('[data-id="gitGeneratedFilesHint"]')).toHaveText('Generated/dependency files excluded from bulk staging: 2.', { timeout: 15_000 })
    await expect(page.locator('[data-id="gitStageAll"]')).toHaveText('Stage source files')
    await page.locator('[data-id="gitStageAll"]').click()
    await expect(page.locator('[data-id="gitFileRow"]').filter({ hasText: 'contracts/QaSource.sol' }).locator('[data-id="gitUnstageFile"]')).toBeVisible({ timeout: 15_000 })
    const generatedFiles = page.locator('[data-id="gitGeneratedFiles"]')
    await generatedFiles.locator('summary').click()
    await expect(generatedFiles).toHaveAttribute('open', '')
    await expect(page.locator('[data-id="gitFileRow"]').filter({ hasText: '.deps/Generated.sol' }).locator('[data-id="gitStageFile"]')).toBeVisible()
    await expect(page.locator('[data-id="gitFileRow"]').filter({ hasText: 'artifacts/Generated.json' }).locator('[data-id="gitStageFile"]')).toBeVisible()
    await expect(page.locator('[data-id="gitStatus"]')).toHaveText('Source files staged: 1; generated/dependency files skipped: 2. Stage skipped files individually if needed.')
  })

  test('TC-QA-003: terminal history follows the active workspace', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    const workspaceSelect = page.locator('select[data-id="workspacesSelect"]')
    const firstWorkspace = await workspaceSelect.inputValue()
    const scope = page.locator('[data-id="terminalWorkspaceScope"]')
    await expect(scope).toHaveText(`Workspace: ${firstWorkspace}`, { timeout: 15_000 })
    await expect(page.locator('#terminalCli')).toBeVisible()
    await expect(page.locator('[data-id="terminalContainer"]')).toHaveAttribute('tabindex', '0')
    await expect(page.locator('[data-id="terminalContainer"]')).toHaveAttribute('role', 'log')

    await runTerminalCommand(page, 'QA_WORKSPACE_A_ONLY')
    const journal = page.locator('[data-id="terminalJournal"]')
    await expect(journal).toContainText('QA_WORKSPACE_A_ONLY')

    await ensureFilePanel(page)
    await page.locator('[data-id="workspaceCreate"]').click()
    await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill('qa-terminal-b')
    await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(scope).toHaveText('Workspace: qa-terminal-b', { timeout: 15_000 })
    await expect(journal).not.toContainText('QA_WORKSPACE_A_ONLY')

    await runTerminalCommand(page, 'QA_WORKSPACE_B_ONLY')
    await expect(journal).toContainText('QA_WORKSPACE_B_ONLY')
    await workspaceSelect.selectOption(firstWorkspace)
    await expect(scope).toHaveText(`Workspace: ${firstWorkspace}`, { timeout: 15_000 })
    await expect(journal).toContainText('QA_WORKSPACE_A_ONLY')
    await expect(journal).not.toContainText('QA_WORKSPACE_B_ONLY')

    // A persisted workspace is restored by the React explorer after the host
    // plugins have already begun activating. The bounded Terminal handshake
    // must converge instead of leaving the mature profile at "loading…".
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    await expect(page.locator('[data-id="terminalWorkspaceScope"]')).toHaveText(`Workspace: ${firstWorkspace}`, { timeout: 10_000 })
  })

  test('TC-QA-004: duplicate persisted notifications collapse to one entry', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    await page.evaluate(() => {
      const item = { title: 'GitHub connected', message: 'Connected as octo-demo', type: 'success', createdAt: '2026-09-02T00:00:00.000Z', read: false }
      window.localStorage.setItem('tronide.home.notifications', JSON.stringify([item, { ...item, createdAt: '2026-09-02T00:00:01.000Z' }]))
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    await page.locator('[data-id="headerNotificationsButton"]').click()
    const panel = page.locator('[data-id="headerNotificationsPanel"]')
    await expect(panel.locator('.notification-row')).toHaveCount(1)
    await expect(panel).toContainText('Connected as octo-demo')
    await expect.poll(() => page.evaluate(() => JSON.parse(window.localStorage.getItem('tronide.home.notifications') || '[]').length)).toBe(1)
  })

  test('TC-QA-005: a stale tall-terminal preference cannot crush the editor', { tag: '@gate' }, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 685 })
    await page.addInitScript(() => {
      const key = 'config-v0.8:.remix.config'
      const config = JSON.parse(window.localStorage.getItem(key) || '{}')
      config['terminal-top-offset'] = 500
      window.localStorage.setItem(key, JSON.stringify(config))
    })
    await gotoHome(page)
    await ensureFilePanel(page)
    const storage = page.locator(treeItem('contracts/1_Storage.sol'))
    if (!await storage.isVisible().catch(() => false)) await page.locator(treeItem('contracts')).click()
    await storage.click()
    await expect(page.locator('#input')).toBeVisible({ timeout: 15_000 })

    const visibleEditorHeight = await page.locator('#input').evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0))
    })
    expect(visibleEditorHeight).toBeGreaterThanOrEqual(360)
    await expect(page.locator('[data-id="terminalContainer"]')).toBeVisible()
  })
})
