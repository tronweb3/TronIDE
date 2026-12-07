import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
import * as fs from 'fs'
import * as path from 'path'

// Opt in only with a real authenticated daemon sharing an owned fixture.
test.use({ video: 'off' })
for (const state of ['no file', 'unchanged file', 'saved file', 'unsaved file', 'switch while connected']) {
  test(`remixd workspace recovery: ${state}`, async ({ page }) => {
    test.skip(!process.env.TRONIDE_REMIXD_FIXTURE, 'Requires a dedicated fixture daemon on loopback')
    const daemonPort = process.env.TRONIDE_REMIXD_PORT || '65520'
    if (daemonPort !== '65520') {
    // Redirect transport only to the dedicated real daemon, so another local
    // session's default-port daemon is never read, stopped or reconfigured.
      await page.route('http://127.0.0.1:65520/**', async route => {
        const response = await route.fetch({ url: route.request().url().replace(':65520', `:${daemonPort}`) })
        await route.fulfill({ response })
      })
      await page.addInitScript(port => {
        const NativeWebSocket = window.WebSocket
        window.WebSocket = class extends NativeWebSocket {
          constructor (url: string | URL, protocols?: string | string[]) {
            super(String(url).replace('ws://127.0.0.1:65520', `ws://127.0.0.1:${port}`), protocols)
          }
        }
      }, daemonPort)
    }
    const errors: string[] = []
    await page.addInitScript(() => { (Error as any).stackTraceLimit = 50 })
    page.on('pageerror', error => errors.push(error.stack || String(error)))
    await blockCompilerSources(page)
    await gotoHome(page)
    const selector = page.locator('[data-id="workspacesSelect"]')
    const original = await selector.inputValue()
    const originals = await selector.locator('option').allTextContents()
    const originalValues = await selector.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))
    const manager = page.locator('#icon-panel div[plugin="pluginManager"]')
    await manager.click()
    await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
    await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
    await expect(selector).toHaveValue(' - connect to localhost - ', { timeout: 30000 })
    if (state !== 'no file') {
      await page.locator('#icon-panel div[plugin="filePanel"]').click()
      await page.locator('[data-path="README.md"]').click()
      await expect(page.locator('#input')).toBeVisible()
      await manager.click()
    }
    if (state === 'saved file' || state === 'unsaved file') {
      const fixture = path.join(process.env.TRONIDE_REMIXD_FIXTURE!, 'README.md')
      const originalBytes = fs.readFileSync(fixture, 'utf8')
      const edited = `${originalBytes}\nSynthetic ${state} regression.\n`
      try {
        await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), edited)
        if (state === 'saved file') {
          await page.keyboard.press('Control+S')
          await expect.poll(() => fs.readFileSync(fixture, 'utf8')).toBe(edited)
        }
        await page.locator('[data-id="pluginManagerComponentDeactivateButtonremixd"]').click()
        if (state === 'unsaved file') {
          const warning = page.locator('[data-id="modalDialogContainer"]').filter({ hasText: 'RemixD disconnected. Reconnect or copy your unsaved edits before switching workspaces.' })
          await expect(warning).toBeVisible()
          expect(await page.evaluate(() => (document.getElementById('input') as any).editor.getValue())).toBe(edited)
          expect(fs.readFileSync(fixture, 'utf8')).toBe(originalBytes)
          expect(await page.evaluate(() => (window as any).remixFileSystem.existsSync('/.workspaces/null'))).toBe(false)
          expect(await selector.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))).toEqual(originalValues)
          expect(errors).toEqual([])
          await warning.locator('#modal-footer-ok').click()
          await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
          await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
          await expect.poll(() => fs.readFileSync(fixture, 'utf8')).toBe(edited)
          await page.locator('#icon-panel div[plugin="filePanel"]').click()
          await selector.selectOption(original)
          await expect(selector).toHaveValue(original)
          expect(await selector.locator('option').allTextContents()).toEqual(originals)
          expect(errors).toEqual([])
          return
        }
        await expect(selector).toHaveValue(original)
      } finally {
      // Only the explicitly owned fixture is ever changed by this test.
        fs.writeFileSync(fixture, originalBytes)
      }
    } else if (state === 'switch while connected') {
      await page.locator('#icon-panel div[plugin="filePanel"]').click()
      await selector.selectOption(original)
    } else {
      await page.locator('[data-id="pluginManagerComponentDeactivateButtonremixd"]').click()
    }
    await expect(selector).toHaveValue(original)
    await expect(selector).toBeEnabled()
    if (!await selector.isVisible()) await page.locator('#icon-panel div[plugin="filePanel"]').click()
    await expect(page.locator('[data-id="treeViewLitreeViewItemcontracts"]')).toBeVisible()
    await expect(page.locator('[data-id="modalDialogContainer"]').filter({ hasText: 'Another workspace change' })).toHaveCount(0)
    await expect(page.locator('[data-path="README.md"]')).toBeHidden()
    expect(await selector.locator('option').allTextContents()).toEqual(originals)
    expect(errors).toEqual([])
    // The restored browser provider must really be usable, not just relabelled.
    expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/default_workspace/contracts/1_Storage.sol', 'utf8'))).toContain('contract Storage')
  })
}
