import { test, expect } from '@playwright/test'
import { blockCompilerSources, dismissWelcomeModal, gotoHome, seedGithubBffSession, treeItem } from './helpers'

// Regression: "Commit current file" lives on the Home tab, but switching to the
// Home tab runs fileManager.unselectCurrentFile() (main-view showApp), clearing
// config.currentFile. So fileManager.currentFile() was always '' by the time the
// button was clicked → the commit was permanently blocked with "open a file
// first", even with a file tab still open. The fix falls back to the still-open
// editor file (last selected / getOpenedFiles), so the gate passes on Home.
test.describe('GitHub commit from the Home tab', () => {
  test('CV-GH-COMMIT-2: imported scoped files commit as JSON through the BFF', async ({ page }) => {
    const path = '.deps/npm/@scope/QaScoped185.sol'
    const apiPath = '/api/repos/qa/scoped/contents/.deps/npm/%40scope/QaScoped185.sol'
    const fileUrl = `https://github.com/qa/scoped/blob/main/${path}`
    const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.6;\ncontract QaScoped185 {}\n'
    const content = Buffer.from(source).toString('base64')
    await blockCompilerSources(page)
    await page.route('**/api/repos/qa/scoped/**', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET, PUT, OPTIONS'
      }
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      if (url.pathname.endsWith('/contents')) {
        const exists = !url.searchParams.has('ref') || url.searchParams.get('ref') === 'main'
        return route.fulfill({
          status: exists ? 200 : 404,
          contentType: 'application/json',
          headers,
          body: JSON.stringify(exists ? [] : { message: 'Not Found' })
        })
      }
      // Match the real BFF contract: JSON text without the JSON media type is rejected.
      const unsupported = request.method() === 'PUT' &&
        request.headers()['content-type']?.split(';')[0].trim() !== 'application/json'
      await route.fulfill({
        status: unsupported ? 415 : 200,
        contentType: 'application/json',
        headers,
        body: JSON.stringify(unsupported
          ? { error: 'unsupported_media_type' }
          : { type: 'file', encoding: 'base64', size: Buffer.byteLength(source), sha: 'existing-scoped-sha', content, ...(request.method() === 'PUT' ? { commit: { sha: 'confirmed-scoped-commit' } } : {}) })
      })
    })
    await gotoHome(page)
    await seedGithubBffSession(page)
    const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
    await page.locator('[data-id="landingGithubTokenImport"]').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox').fill(fileUrl)
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(page.locator(treeItem(`github/qa/scoped/${path}`))).toBeVisible()
    await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', /QaScoped185\.sol$/)

    await page.locator('remix-tab').getByRole('button', { name: 'Home', exact: true }).click()
    await page.locator('[data-id="landingGithubTokenCommit"]').click()
    await dialog.getByRole('textbox').fill(fileUrl)
    const completed = page.waitForResponse(response =>
      response.request().method() === 'PUT' && new URL(response.url()).pathname.endsWith(apiPath))
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    const response = await completed
    expect(response.status()).toBe(200)
    expect(response.request().headers()['content-type']).toBe('application/json')
    expect(response.request().postDataJSON()).toEqual({
      message: `Update ${path} from TronIDE`, content, branch: 'main', sha: 'existing-scoped-sha'
    })
    await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
    await expect(page.getByText(/GitHub commit created/)).toBeVisible()
  })

  test('CV-GH-COMMIT-1: commit is not blocked after the Home tab clears currentFile', async ({ page }) => {
    test.setTimeout(45_000)
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
    // Import/Commit are intentionally unavailable until an opaque BFF session
    // exists. Seed the non-secret test handle before exercising the current-file
    // fallback that this regression covers.
    await seedGithubBffSession(page)

    // Open a file in the editor. The TRON template card now opens a chooser
    // (template picker) rather than directly seeding a file, so pick a template
    // and confirm to seed + open it — mirroring TC-TPL-003.
    await page.locator('[data-id="landingDappStarterCard"]').first().click({ timeout: 15_000 })
    const templateSelect = page.locator('select[data-id="landingTemplateSelect"]')
    await templateSelect.waitFor({ state: 'visible', timeout: 10_000 })
    await templateSelect.selectOption('trc721-minimal')
    await page.locator('#modal-footer-ok').click()
    await page.locator('remix-tab[id$="TRC721Minimal.sol"]').waitFor({ state: 'visible', timeout: 15_000 })
    await page.locator('#input').waitFor({ timeout: 10_000 })
    // editor now holds a file
    const hasFile = await page.evaluate(() => {
      const el = document.getElementById('input') as any
      return !!(el && el.editor && el.editor.session.getValue())
    })
    expect(hasFile).toBe(true)

    // Switch to the Home tab — this is what clears currentFile (the bug trigger).
    await page.locator('span.title', { hasText: 'Home' }).first().click({ timeout: 8_000 })
    await page.waitForTimeout(1200)
    const currentFileNowEmpty = await page.evaluate(() => {
      try { return (JSON.parse(localStorage.getItem('config-v0.8:.remix.config') || '{}').currentFile || '') === '' } catch { return false }
    })
    expect(currentFileNowEmpty).toBe(true) // confirms the bug condition is reproduced

    // Expand Advanced Tools and click Commit current file.
    const toggle = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await toggle.count() && (await toggle.getAttribute('aria-expanded')) !== 'true') {
      await toggle.click()
      await page.waitForTimeout(700)
    }
    const commit = page.locator('[data-id="landingGithubTokenCommit"]')
    await commit.scrollIntoViewIfNeeded()
    await commit.click({ timeout: 8_000 })
    await page.waitForTimeout(1200)

    // The gate must PASS: it should ask for the destination URL, not block with
    // "No file is open in the editor".
    await expect(page.locator('[data-id="modalDialogCustomPromptText"]')).toBeVisible({ timeout: 8_000 })
    await expect(page.locator('body')).not.toContainText('No file is open in the editor')
  })
})
