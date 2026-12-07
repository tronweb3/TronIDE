import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import { gotoHome, blockCompilerSources } from './helpers'
const captured = new Map<string, any>()
test.afterEach(async ({ page }, info) => { const state = captured.get(info.testId); if (state) state.pageUrl = page.url(); if (state) await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(state, null, 2)) })
for (const rep of [1]) {
  test('Public local plugin reactivation holds one transport under repeated activation #' + rep, { tag: '@gate' }, async ({ page, baseURL }, info) => {
    await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
    const origin = new URL(baseURL!).origin
    await page.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort())
    await page.routeWebSocket('**/*', ws => ws.close()); await blockCompilerSources(page)
    const endpoint = 'https://localhost:39117/qa-pending'; const name = 'qaPendingWidget' + rep
    const state:any = { requests: 0, hold: false, started: false, observations: [], console: [] }; captured.set(info.testId, state); page.on('console', m => { if (m.text().includes('Cannot activate'))state.console.push(m.text()) })
    let releases:Array<()=>void> = []; const release = () => { for (const fn of releases)fn(); releases = [] }
    await page.route(endpoint, async route => {
      state.requests++; if (state.hold) { state.started = true; await new Promise<void>(resolve => releases.push(resolve)) }
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>QA-PLUGIN-HEALTHY</h1><script>addEventListener(\'message\',event=>{const m=event.data;if(m&&m.key===\'handshake\'&&[\'request\',\'call\'].includes(m.action))parent.postMessage({action:\'response\',name:m.name,key:m.key,id:m.id,payload:[]},event.origin)})</script>' }).catch(() => {})
    })
    await gotoHome(page)
    async function manager () { if (!await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').isVisible()) await page.locator('#icon-panel div[plugin="pluginManager"]').click() }
    await manager(); await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
    await page.locator('[data-id="localPluginName"]').fill(name); await page.locator('[data-id="localPluginUrl"]').fill(endpoint); await page.locator('#modal-footer-ok').click()
    await expect(page.frameLocator('#plugin-' + name).getByRole('heading')).toHaveText('QA-PLUGIN-HEALTHY')
    await manager(); const deactivate = page.locator('[data-id="pluginManagerComponentDeactivateButton' + name + '"]'); const activate = page.locator('[data-id="pluginManagerComponentActivateButton' + name + '"]')
    await deactivate.click(); await expect(activate).toBeVisible(); expect(state.requests).toBe(1)
    // Same delayed transport with exactly one public activation is the normal control.
    state.hold = true; await activate.click(); await expect.poll(() => state.started).toBe(true); state.hold = false; release()
    await expect(page.frameLocator('#plugin-' + name).getByRole('heading')).toHaveText('QA-PLUGIN-HEALTHY'); await expect(deactivate).toBeAttached(); expect(state.requests).toBe(2)
    state.observations.push({ phase: 'normal-held-single-click', requests: state.requests, iframes: await page.locator('#plugin-' + name).count(), active: true })
    await manager(); await deactivate.click(); await expect(activate).toBeVisible(); state.started = false
    state.hold = true
    try {
      await activate.click(); await expect.poll(() => state.started).toBe(true)
      state.observations.push({ phase: 'pending', activateVisible: await activate.isVisible(), deactivateVisible: await deactivate.isVisible(), iframes: await page.locator('#plugin-' + name).count(), requests: state.requests })
      await expect(activate).toBeDisabled()
      const bounds = await activate.boundingBox(); expect(bounds).toBeTruthy(); await page.mouse.click(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2)
      state.observations.push({ phase: 'second-click', iframes: await page.locator('#plugin-' + name).count(), requests: state.requests })
    } finally { state.hold = false; release() }
    await fs.writeFile(info.outputPath('before-settle.json'), JSON.stringify(state, null, 2))
    await expect(deactivate).toBeAttached(); await expect(page.frameLocator('#plugin-' + name).getByRole('heading')).toHaveText('QA-PLUGIN-HEALTHY')
    state.observations.push({ phase: 'settled', iframes: await page.locator('#plugin-' + name).count(), requests: state.requests })
    await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(state, null, 2)); await page.screenshot({ path: info.outputPath('plugin-settled.png') })
    expect(state.requests).toBe(3); await expect(page.locator('#plugin-' + name)).toHaveCount(1)
  })
}
