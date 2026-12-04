/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources, ensureSidePanel } from './helpers'
import fs from 'node:fs/promises'

test('QA251 #38 public WebSocket plugin retains recovery after three successful reconnects', async ({ page }, info) => {
  const connections: any[] = []; const observations: any[] = []
  let handshakes = 0
  const endpoint = 'ws://127.0.0.1:39118/qa251'
  await page.routeWebSocket(endpoint, socket => {
    const record: any = { socket, messages: [], completed: false }; connections.push(record)
    socket.onMessage(data => {
      const message = JSON.parse(String(data)); record.messages.push(message)
      if (['request', 'call'].includes(message.action) && message.key === 'handshake') {
        socket.send(JSON.stringify({ action: 'response', name: message.name, key: message.key, id: message.id, payload: [] }))
        record.completed = true; handshakes++
      }
    })
  })
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentPluginSearchButton"]')
  await page.locator('[data-id="pluginManagerComponentPluginSearchButton"]').click()
  await page.locator('[data-id="localPluginName"]').fill('qa251RecoveryEvidence')
  await page.locator('[data-id="localPluginUrl"]').fill(endpoint)
  await page.locator('[data-id="localPluginRadioButtonws"]').check()
  await page.locator('[data-id="localPluginRadioButtonnone"]').check()
  await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
  try {
    await expect.poll(() => handshakes).toBe(1)
    for (let cycle = 1; cycle <= 4; cycle++) {
      await connections.at(-1).socket.close({ code: 1011, reason: 'isolated QA251 loss ' + cycle })
      await expect.poll(() => handshakes).toBe(cycle + 1)
      observations.push({ cycle, connections: connections.length, handshakes })
    }
    await fs.writeFile(info.outputPath('38-observed.json'), JSON.stringify({ observations, messages: connections.map(({ messages }) => messages) }, null, 2))
    await page.screenshot({ path: info.outputPath('38-after-fourth-loss.png') })
    expect(observations.map(row => row.handshakes)).toEqual([2, 3, 4, 5])
  } finally {
    await fs.writeFile(info.outputPath('38-observed-final.json'), JSON.stringify({ observations, connectionCount: connections.length, handshakes }, null, 2))
  }
})

for (const locale of ['zh-CN', 'zh-TW']) {
  test('QA251 #45 original Home task load-failure message is localized in ' + locale, async ({ page }, info) => {
    let chunkFailures = 0
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    await page.route(/\/ai-panel\.[a-f0-9]+\.js(?:\?|$)/, route => { chunkFailures++; return route.abort('failed') })
    await blockCompilerSources(page); await gotoHome(page)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await page.locator('[data-id="landingAiTaskCodeTest"]').click()
    const bell = page.locator('[data-id="headerNotificationsButton"]')
    await expect.poll(() => chunkFailures).toBeGreaterThan(0)
    const expected = locale === 'zh-CN' ? '请检查网络连接后重试。' : '請檢查網路連線後重試。'
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]').length)).toBeGreaterThan(0)
    await bell.click()
    const panel = page.locator('[data-id="headerNotificationsPanel"]')
    await expect(panel).toBeVisible()
    const text = await panel.innerText()
    const records = await page.evaluate(() => JSON.parse(localStorage.getItem('tronide.home.notifications') || '[]'))
    await fs.writeFile(info.outputPath('45-rendered.json'), JSON.stringify({ locale, chunkFailures, text, records }, null, 2))
    await page.screenshot({ path: info.outputPath('45-visible-message.png') })
    expect(text).toContain(expected)
    expect(text).not.toContain('Check your connection and retry.')
  })
}
