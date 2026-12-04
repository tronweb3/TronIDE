import { test, expect, Page } from '@playwright/test'
import { gotoHome, createFile, setEditorText } from './helpers'
import fs from 'node:fs'

async function manager (page: Page) {
  await page.locator('#verticalIconsKindpluginManager').click()
  await expect(page.locator('[data-id="pluginManagerComponentActivateButtonrestorebackupzip"]')).toBeVisible()
}
async function run (page: Page, script: string) {
  const input = page.locator('#terminalCliInput')
  await input.fill(script)
  await input.press('Enter')
}

test.describe('IDE platform QA regressions', () => {
  test('IDE-01/07: console preserves pasted Unicode/newlines/selection as inert text and exposes a textbox', { tag: '@gate' }, async ({ page, context }) => {
    await gotoHome(page)
    const input = page.getByRole('textbox', { name: 'JavaScript console', exact: true })
    await expect(input).toHaveAttribute('aria-multiline', 'true')
    await expect(input).toHaveAttribute('title', 'Enter to run; Ctrl+Enter for a new line')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const script = '// 中文🙂\nconsole.log("粘贴测试🙂")'
    await page.evaluate(text => navigator.clipboard.writeText(text), script)
    await input.focus()
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V')
    await expect(input).toHaveText(script)
    await input.press('Enter')
    await expect(page.locator('#journal')).toContainText('粘贴测试🙂')
    await input.fill('replace this')
    await input.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
    await page.evaluate(() => navigator.clipboard.writeText('<img src=x onerror=alert(1)>'))
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V')
    await expect(input).toHaveText('<img src=x onerror=alert(1)>')
    await expect(input.locator('img')).toHaveCount(0)
  })

  test('IDE-03/09: logs and JavaScript statements execute once without spurious JSON or syntax errors', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    await run(page, 'console.log("QA_LOG_ONLY")')
    await expect(page.locator('#journal')).toContainText('QA_LOG_ONLY')
    await run(page, 'const qaValue = 7; console.log("DECLARATION", qaValue)')
    await expect(page.locator('#journal')).toContainText('DECLARATION')
    await run(page, 'console.log(undefined, "UNDEFINED_OK", 1n)')
    await expect(page.locator('#journal')).toContainText('UNDEFINED_OK')
    await run(page, 'Promise.resolve("PROMISE_OK")')
    await expect(page.locator('#journal')).toContainText('PROMISE_OK')
    await run(page, '1 + 1')
    await expect(page.locator('#journal').getByText('2', { exact: true })).toBeVisible()
    const output = await page.locator('#journal').innerText()
    expect(output).not.toMatch(/not valid JSON|Unexpected token/)
    expect(output.match(/QA_LOG_ONLY/g)).toHaveLength(1)
  })

  test('IDE-02/10: clearing APIs stays cleared; validation preserves form, values and correction focus', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page); await manager(page)
    await page.getByRole('button', { name: 'Connect to a Local Plugin', exact: true }).click()
    await page.locator('#plugin-name').fill('qaLocal')
    await page.locator('#plugin-methods').fill('qaPing')
    await page.locator('#plugin-methods').fill('')
    await page.locator('#plugin-url').fill('not-a-url')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#local-plugin-form')).toBeVisible()
    await expect(page.locator('#local-plugin-form [role="alert"]')).toContainText(/invalid|valid URL/i)
    await expect(page.locator('#plugin-url')).toBeFocused()
    await expect(page.locator('#plugin-name')).toHaveValue('qaLocal')
    await page.locator('#modal-footer-cancel').click()
    await page.getByRole('button', { name: 'Connect to a Local Plugin', exact: true }).click()
    await expect(page.locator('#plugin-methods')).toHaveValue('')
    await expect(page.locator('#plugin-name')).toHaveValue('qaLocal')
    await page.locator('#plugin-name').fill('editor')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('#plugin-name')).toBeFocused()
    await expect(page.locator('#local-plugin-form [role="alert"]')).toContainText('reserved')
    await page.keyboard.press('Escape')
    await expect(page.locator('#modal-dialog')).toHaveCount(0)
  })

  test('IDE-04: activating debugger after an editor event is atomic and can be toggled repeatedly', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    await createFile(page, 'qa-platform-note.txt')
    await setEditorText(page, 'Editor event before first debugger activation')
    // The editor debounce publishes contentChanged after the actual edit.
    await expect.poll(() => page.evaluate(() => (window as any).remixFileSystem.readFileSync('.workspaces/default_workspace/qa-platform-note.txt', 'utf8'))).toContain('Editor event')
    await manager(page)
    const activate = page.locator('[data-id="pluginManagerComponentActivateButtondebugger"]')
    const deactivate = page.locator('[data-id="pluginManagerComponentDeactivateButtondebugger"]')
    for (let n = 0; n < 3; n++) {
      await activate.click()
      await expect(deactivate).toBeVisible({ timeout: 30000 })
      await page.locator('#verticalIconsKinddebugger').click()
      await expect(page.locator('#debugView')).toBeVisible()
      await page.locator('#verticalIconsKindpluginManager').click()
      await deactivate.click()
      await expect(page.locator('#verticalIconsKinddebugger')).toHaveCount(0)
    }
    await expect(page.getByText(/Plugin debugger already rendered/)).toHaveCount(0)
  })

  test('IDE-05: exported project notification is readable and reflects the downloaded manifest', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
    if (await advanced.getAttribute('aria-expanded') === 'false') await advanced.click()
    await page.locator('[data-id="landingProjectBundleExport"]').click()
    const promise = page.waitForEvent('download')
    await page.locator('#modal-footer-ok').click()
    const download = await promise
    const bundle = JSON.parse(fs.readFileSync((await download.path())!, 'utf8'))
    const messages = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]'))
    const notice = messages.find((item: any) => item.title === 'Project hand-off exported')
    expect(notice.message).toContain(`${bundle.manifest.source.fileCount} source file(s)`)
    expect(notice.message).not.toContain('[object')
    await page.getByRole('button', { name: 'Open notifications' }).click()
    await expect(page.getByText(notice.message, { exact: true }).first()).toBeVisible()
  })

  test('IDE-06: console output has readable contrast in Dark and Light themes', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page)
    await run(page, 'console.log("CONTRAST_PROBE")')
    const output = page.locator('#journal').getByText('CONTRAST_PROBE', { exact: true })
    await expect(output).toBeVisible()
    await page.locator('#verticalIconsKindsettings').click()
    for (const theme of ['Dark', 'Light']) {
      await page.locator(`[data-id="settingsTabTheme${theme}"]`).check({ force: true })
      await expect.poll(async () => output.evaluate(node => {
        const luminance = (rgb: string) => {
          const c = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(n => { const v = n / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 })
          return c[0] * .2126 + c[1] * .7152 + c[2] * .0722
        }
        const foreground = luminance(getComputedStyle(node).color)
        let parent: Element | null = node
        let background = 'rgb(255, 255, 255)'
        while (parent) { const color = getComputedStyle(parent).backgroundColor; if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') { background = color; break } parent = parent.parentElement }
        const bg = luminance(background)
        return (Math.max(foreground, bg) + .05) / (Math.min(foreground, bg) + .05)
      })).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('IDE-08: Chinese platform dialogs, plugin descriptions and backup iframe follow language switches', { tag: '@gate' }, async ({ page }) => {
    await gotoHome(page); await manager(page)
    const language = page.locator('[data-id="headerInterfaceLanguage"]')
    for (const [locale, title, side] of [['zh-CN', '本地插件', '侧边面板'], ['zh-TW', '本機外掛', '側邊面板']]) {
      await language.selectOption(locale)
      await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
      await expect(page.locator('#modal-title-h6')).toHaveText(title)
      await expect(page.locator('#local-plugin-form')).toContainText(side)
      await page.locator('#modal-footer-cancel').click()
      await expect(page.locator('#remixPluginManagerListItem_contractVerification')).not.toContainText('Compile and verify')
    }
    await page.locator('[data-id="pluginManagerComponentActivateButtonrestorebackupzip"]').click()
    const iframe = page.frameLocator('#plugin-restorebackupzip')
    await expect(iframe.getByRole('heading', { name: '還原 TronIDE ZIP 備份' })).toBeVisible()
    await language.selectOption('zh-CN')
    await expect(iframe.getByRole('heading', { name: '恢复 TronIDE ZIP 备份' })).toBeVisible()
    await iframe.locator('#file-input').setInputFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid') })
    await expect(iframe.locator('#restore-status')).toContainText('无法读取备份')
    await language.selectOption('en')
    await expect(iframe.locator('#restore-status')).toContainText('Cannot read backup zip:')
  })
})

test('local plugin form load failures explain the problem and can be retried without reloading the IDE', { tag: '@gate' }, async ({ page }) => {
  let failures = 0
  await page.route('**/local-plugin-form*.js', route => ++failures === 1 ? route.abort('failed') : route.continue())
  await gotoHome(page); await manager(page)
  const button = page.locator('[data-id="pluginManagerComponentPluginSearchButton"]')
  await button.click()
  await expect(page.getByText(/Cannot create Plugin.*Loading chunk/)).toBeVisible()
  await expect(button).toBeEnabled()
  await button.click()
  await expect(page.locator('#local-plugin-form')).toBeVisible()
  await page.locator('#modal-footer-cancel').click()
  await expect(page.locator('#modal-dialog')).toHaveCount(0)
})
