import { test, expect } from '@playwright/test'
import { gotoHome, ensureSidePanel } from './helpers'

for (const theme of ['Dark', 'Light']) {
  test(`UI-01: verification records and instructions remain readable in ${theme}`, { tag: '@gate' }, async ({ page }, info) => {
    await page.addInitScript(theme => {
      localStorage.setItem('config-v0.8:.remix.config', JSON.stringify({ 'settings/theme': theme }))
      // Synthetic metadata only; no node request, compiler or wallet is needed
      // to exercise the actual persisted-history renderer.
      localStorage.setItem('tronide.contractVerification.tasks.v1', JSON.stringify([{
        id: 'ui-readability', key: 'ui-readability', network: 'nile', workspace: 'default_workspace',
        address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', contractName: 'UIReadability',
        sourceFile: 'contracts/UIReadability.sol', sourceFingerprint: 'ui-fixture', compilerVersion: '0.8.20',
        status: 'verified', statusMessage: 'Synthetic verification history for layout testing.',
        updatedAt: 1791763200000, lastCheckedAt: 1791763200000
      }]))
    }, theme)
    await gotoHome(page)
    // This optional plugin is inactive in a fresh browser profile.
    if (!await page.locator('#icon-panel div[plugin="contractVerification"]').count()) {
      await page.locator('#icon-panel div[plugin="pluginManager"]').click()
      await page.locator('[data-id="pluginManagerComponentActivateButtoncontractVerification"]').click()
    }
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    const row = page.locator('[data-id="contractVerificationTaskHistoryEntry"]')
    await row.locator('summary').click()
    await expect(row).toContainText('contracts/UIReadability.sol')
    const selectors = [
      '[data-id="contractVerificationTaskHistoryEntry"] summary',
      '[data-id="contractVerificationTaskHistoryEntry"] details > div',
      '[data-id="contractVerificationTaskHistoryEntry"] time',
      '[data-id="contractVerificationStatusResult"]',
      'label:has([data-id="contractVerificationNetworkSelect"])'
    ]
    const metrics = await page.locator(selectors.join(',')).evaluateAll(elements => elements.map(element => {
      const luminance = (rgb: string) => (rgb.match(/[\d.]+/g) || []).slice(0, 3).map(Number)
        .map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 })
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
      let background = 'rgb(255, 255, 255)'
      for (let parent: Element | null = element; parent; parent = parent.parentElement) {
        const color = getComputedStyle(parent).backgroundColor
        if (color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') { background = color; break }
      }
      const foreground = getComputedStyle(element).color
      const a = luminance(foreground); const b = luminance(background)
      return { text: element.textContent, foreground, background, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) }
    }))
    await info.attach('computed-contrast', { body: JSON.stringify(metrics), contentType: 'application/json' })
    expect(metrics.length).toBeGreaterThanOrEqual(4)
    for (const metric of metrics) expect.soft(metric.ratio, `${theme}: ${metric.text}`).toBeGreaterThanOrEqual(4.5)
    await page.locator('[data-id="contractVerificationTaskHistory"]').screenshot({ path: info.outputPath('history.png') })
    // Reopening must retain both readable history and the existing workflow.
    await ensureSidePanel(page, 'filePanel', '[data-id="filePanelFileExplorerTree"]')
    await ensureSidePanel(page, 'contractVerification', '[data-id="contractVerificationPlugin"]')
    await expect(row).toContainText('UIReadability')
    await expect(page.locator('[data-id="contractVerificationCompileCurrent"]')).toBeEnabled()
  })
}
