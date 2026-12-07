import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { blockCompilerSources, dismissAnalyticsConsent } from './helpers'

// Real helper sessions must not leave daemon-issued tokens in traces or videos.
test.use({ trace: 'off', video: 'off' })

async function ready (page: Page) {
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await blockCompilerSources(page)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
  await dismissAnalyticsConsent(page)
  // Do not snapshot the transient startup "none" option as a user's workspace.
  await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('default_workspace')
}

async function connectDialog (page: Page) {
  await page.locator('#icon-panel div[plugin="pluginManager"]').click()
  await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
  return page.locator('[data-id="modalDialogContainer"]')
}

const guidance = {
  en: { requirement: 'The upstream remixd package is not compatible.', fallback: 'import your files into a browser workspace instead.' },
  'zh-CN': { requirement: '普通上游 remixd 包不兼容。', fallback: '将文件导入浏览器工作区。' },
  'zh-TW': { requirement: '一般上游 remixd 套件不相容。', fallback: '將檔案匯入瀏覽器工作區。' }
}

for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
  test(`remixd guidance requires the matching authenticated helper (${locale})`, { tag: '@gate' }, async ({ page, baseURL }) => {
    await ready(page)
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    const selector = page.locator('[data-id="workspacesSelect"]')
    const original = await selector.inputValue()
    const modal = await connectDialog(page)
    await expect(modal).toContainText(guidance[locale].requirement)
    await expect(modal).toContainText(guidance[locale].fallback)
    await expect(modal.locator('a[href$="/-/packages"]')).toHaveCount(0)
    await expect(modal).not.toContainText('tronide-remixd.zip')
    await expect(modal).toContainText(`pnpm nx serve remixd --folder="<path-to-the-shared-folder>" --remixide=${new URL(baseURL!).origin}`)
    await expect(modal.locator('a[href*="npmjs.com"], a[href*="update-to-the-latest-remixd"]')).toHaveCount(0)
    await modal.locator('#modal-footer-cancel').click()
    await expect(selector).toHaveValue(original)
  })
}

test('matching authenticated helper reads and saves only its dedicated fixture', { tag: '@manual' }, async ({ page, context, baseURL }, info) => {
  // The caller starts the documented source or extracted package helper with this exact folder and
  // origin. Never reuse an arbitrary local daemon or a user's working folder.
  test.skip(!process.env.TRONIDE_REMIXD_FIXTURE, 'Requires the matching source helper and an owned fixture')
  test.setTimeout(90_000)
  await context.grantPermissions(['local-network-access'], { origin: new URL(baseURL!).origin })
  const fixture = path.join(process.env.TRONIDE_REMIXD_FIXTURE!, 'README.md')
  const originalBytes = await fs.readFile(fixture, 'utf8')
  expect(originalBytes).toContain('Dedicated QA remixd fixture')
  const edited = `${originalBytes}\nEdited through the real TronIDE localhost workspace.\n`
  const requests: Array<{ path: string, status: number }> = []
  page.on('response', response => {
    if (response.url() === 'http://127.0.0.1:65520/remixd-token') requests.push({ path: '/remixd-token', status: response.status() })
  })
  await ready(page)
  const selector = page.locator('[data-id="workspacesSelect"]')
  const modal = await connectDialog(page)
  await modal.locator('#modal-footer-ok').click()
  await expect(selector).toHaveValue(' - connect to localhost - ', { timeout: 30_000 })
  await page.locator('#icon-panel div[plugin="filePanel"]').click()
  await page.locator('[data-path="README.md"]').click()
  await expect.poll(() => page.evaluate(() => (document.getElementById('input') as any)?.editor.getValue())).toBe(originalBytes)
  try {
    await page.locator('#input').click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText(edited)
    await page.keyboard.press('ControlOrMeta+S')
    await expect.poll(() => fs.readFile(fixture, 'utf8')).toBe(edited)
    await page.locator('#icon-panel div[plugin="pluginManager"]').click()
    await page.locator('[data-id="pluginManagerComponentDeactivateButtonremixd"]').click()
    // Fresh startup can expose the temporary "none" option before its default
    // workspace restores. Disconnect must return to a safe browser workspace,
    // not restore that transient placeholder.
    await expect(selector).toHaveValue('default_workspace')
    await expect(page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]')).toBeVisible()
    expect(requests).toContainEqual({ path: '/remixd-token', status: 200 })
    await fs.writeFile(info.outputPath('helper-observations.json'), JSON.stringify({ actualSourceHelper: !process.env.TRONIDE_REMIXD_PACKAGE, actualPackagedHelper: !!process.env.TRONIDE_REMIXD_PACKAGE, fixture, origin: new URL(baseURL!).origin, readBytes: Buffer.byteLength(originalBytes), writtenBytes: Buffer.byteLength(edited), tokenEndpoint: requests, disconnected: true }, null, 2))
  } finally {
    await page.close()
    await fs.writeFile(fixture, originalBytes)
  }
})

for (const failure of ['legacy-404', 'network-failure']) {
  test('QA200 incompatible token endpoint is actionable and fails closed: ' + failure, { tag: '@gate' }, async ({ page }) => {
    let sockets = 0
    page.on('websocket', () => { sockets++ })
    await page.route('http://127.0.0.1:65520/remixd-token', route => failure === 'legacy-404'
      ? route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'Legacy helper' })
      : route.abort('failed'))
    await ready(page)
    const selector = page.locator('[data-id="workspacesSelect"]')
    const original = await selector.inputValue()
    const modal = await connectDialog(page)
    await modal.locator('#modal-footer-ok').click()
    await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('daemons without /remixd-token are incompatible')
    await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText('Local Network Access permission')
    expect(sockets).toBe(0)
    await expect(selector).toHaveValue(original)
  })
}
