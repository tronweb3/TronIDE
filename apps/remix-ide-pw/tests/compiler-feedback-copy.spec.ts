import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, ensureSidePanel, ensureFilePanel } from './helpers'
const requested = 'soljson-v0.8.6+commit.0e36fba0.js'
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  for (const scenario of ['pending-hash', 'fallback-copy']) {
    test('QA250 compiler feedback ' + scenario + ' ' + locale, { tag: '@gate' }, async ({ page }, info) => {
      test.setTimeout(90000)
      await page.addInitScript(locale => {
        localStorage.setItem('tronide.locale', locale)
        const w = window as any; w.__qa238Toasts = []
        const observe = () => {
          new MutationObserver(() => {
            for (const node of document.querySelectorAll('[data-shared="tooltipPopup"]')) {
              const text = node.textContent?.trim()
              if (text && !w.__qa238Toasts.includes(text)) w.__qa238Toasts.push(text)
            }
          }).observe(document.body, { childList: true, subtree: true, characterData: true })
        }
        if (document.body) observe(); else addEventListener('DOMContentLoaded', observe, { once: true })
      }, locale)
      let release: () => void = () => {}; let started = false
      const held = new Promise<void>(resolve => { release = resolve })
      await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, async route => {
        if (scenario === 'pending-hash' && route.request().url().includes('list.json')) { started = true; await held }
        await route.abort().catch(() => {})
      })
      try {
        await page.goto('/#version=' + encodeURIComponent(requested), { waitUntil: 'domcontentloaded' })
        await dismissWelcomeModal(page)
        await ensureSidePanel(page, 'solidity', '#versionSelector')
        if (scenario === 'pending-hash') {
          await expect.poll(() => started).toBe(true)
          await expect(page.locator('#versionSelector')).toBeDisabled()
          await page.evaluate(() => { location.hash += '&qa238=pending' })
          // A real event-loop turn after the public URL change; not a product delay.
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
          const before = await page.evaluate(() => (window as any).__qa238Toasts)
          expect(before.filter((text: string) => /Using null|使用 null/.test(text))).toEqual([])
          release()
        }
        await expect(page.locator('#versionSelector')).toBeEnabled({ timeout: 30000 })
        await expect(page.locator('#versionSelector')).toHaveValue('builtin')
        const banner = page.locator('[data-id="compilerBuiltinFallbackNotice"]')
        await expect(banner).toBeVisible()
        if (scenario === 'fallback-copy') {
          for (const language of [locale, 'en', 'zh-CN', 'zh-TW']) {
            await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(language)
            const expected = { en: '). Compilations now use 0.8.20.', 'zh-CN': '）。当前编译使用 0.8.20。', 'zh-TW': '）。目前編譯使用 0.8.20。' }[language]
            await expect(banner).toContainText(expected!)
            await expect(banner).toContainText('TRON/TVM')
            await expect(banner.locator('[data-id="compilerRetryRequestedVersion"]')).toBeVisible()
          }
        }
        await page.evaluate(() => { location.hash += '&qa238=settled' })
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        expect((await page.evaluate(() => (window as any).__qa238Toasts)).filter((text: string) => /Using (null|builtin)\.|使用 (null|builtin)。/.test(text))).toEqual([])
        expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('version')).toBe(requested)
        await ensureFilePanel(page)
        await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Feedback238.sol', mimeType: 'text/plain', buffer: Buffer.from('pragma solidity ^0.8.0; contract Feedback238 { uint public value = 238; }') })
        await page.locator('[data-id="treeViewLitreeViewItemFeedback238.sol"]').click()
        await ensureSidePanel(page, 'solidity', '#versionSelector')
        await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 35000 })
        await page.locator('[data-id="compilerContainerCompileBtn"]').click()
        await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Feedback238', { timeout: 30000 })
        await expect(banner).toBeVisible()
      } finally {
        release()
        await info.attach('compiler-feedback-observations', { body: JSON.stringify({ locale, scenario, url: page.url(), toasts: await page.evaluate(() => (window as any).__qa238Toasts).catch(() => []) }), contentType: 'application/json' })
      }
    })
  }
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test('QA250 failed binary waits for explicit retry across equivalent URL spellings ' + locale, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(90000)
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    let requests = 0
    await page.route('**/list.json*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ builds: [{ path: requested, version: '0.8.6', longVersion: '0.8.6+commit.0e36fba0' }] }) }))
    await page.route(/tronprotocol\.github\.io.*soljson-/, route => { requests++; return route.abort() })
    await page.goto('/#version=' + encodeURIComponent(requested), { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await ensureSidePanel(page, 'solidity', '#versionSelector')
    const banner = page.locator('[data-id="compilerBuiltinFallbackNotice"]')
    await expect(banner).toBeVisible({ timeout: 30000 })
    await expect(page.locator('#versionSelector')).toHaveValue('builtin')
    expect(requests).toBeGreaterThan(0)
    const failedRequests = requests
    await page.evaluate(version => { const params = new URLSearchParams(location.hash.slice(1)); params.set('version', version); params.set('qa238', 'equivalent'); location.hash = params.toString() }, requested)
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Binary238.sol', mimeType: 'text/plain', buffer: Buffer.from('pragma solidity ^0.8.0; contract Binary238 { uint public value = 238; }') })
    await page.locator('[data-id="treeViewLitreeViewItemBinary238.sol"]').click()
    await ensureSidePanel(page, 'solidity', '#versionSelector')
    await expect(page.locator('[data-id="compilerContainerCompileBtn"]')).toBeEnabled({ timeout: 35000 })
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Binary238', { timeout: 30000 })
    expect(requests, 'unrelated/encoded hash must not redownload failed compiler').toBe(failedRequests)
    await expect(banner).toBeVisible()
    await banner.locator('[data-id="compilerRetryRequestedVersion"]').click()
    await expect.poll(() => requests).toBeGreaterThan(failedRequests)
    await expect(banner).toBeVisible({ timeout: 30000 })
    await expect(page.locator('#versionSelector')).toHaveValue('builtin')
    await info.attach('binary-failure-retry', { body: JSON.stringify({ locale, failedRequests, afterExplicitRetry: requests, layer: 'synthetic catalog and remote binary failure; real bundled worker and compilation, public URL and retry controls' }), contentType: 'application/json' })
  })
}
