import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, readSavedFile } from './helpers'

const source = 'pragma solidity ^0.8.0; contract Target77 { function value() external pure returns(uint) { return 77; } }'
const hostile = '<img src=x onerror=qa77()>'
for (const [locale, target, expected] of [
  ['en', 'istanbul', 'EVM target "istanbul" is not supported and was ignored. Compilations use the selected compiler\'s default target. Only "tron" is supported as an explicit target.'],
  ['zh-CN', 'istanbul', '不支持 EVM 目标“istanbul”，已忽略该参数。编译将使用所选编译器的默认目标；显式指定目标时仅支持“tron”。'],
  ['zh-TW', 'istanbul', '不支援 EVM 目標「istanbul」，已忽略此參數。編譯將使用所選編譯器的預設目標；明確指定目標時僅支援「tron」。'],
  ['en', 'tron', ''],
  ['en', ' TRON ', ''],
  ['en', '', ''],
  ['en', hostile, `EVM target "${hostile}" is not supported and was ignored. Compilations use the selected compiler's default target. Only "tron" is supported as an explicit target.`]
]) {
  test(`QA250 #77 initial target ${target || 'default'} in ${locale} has accurate feedback and real compiler input`, async ({ page }, info) => {
    await page.addInitScript(locale => {
      localStorage.setItem('tronide.locale', locale)
      const w = window as any
      w.__qa77Inputs = []
      const native = Worker.prototype.postMessage
      Worker.prototype.postMessage = function (...args: any[]) {
        try {
          const data = args[0]
          const input = typeof data?.input === 'string' ? JSON.parse(data.input) : data?.input
          if (data?.cmd === 'compile' && input?.sources?.['Target77.sol']) w.__qa77Inputs.push(input)
        } catch (_) {}
        return native.apply(this, args as any)
      }
    }, locale)
    // Only compiler catalog availability is synthetic; the built-in binary,
    // worker request, compilation, persistence and banner are production code.
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.goto(target ? '/#evmVersion=' + encodeURIComponent(target) : '/', { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30000 })
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Target77.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
    await page.locator('[data-id="treeViewLitreeViewItemTarget77.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]')
    await useBuiltinCompiler(page)
    const notice = page.locator('[data-id="compilerTargetFallbackNotice"]')
    if (expected) await expect(notice).toHaveText(expected)
    else await expect(notice).toHaveCount(0)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Target77', { timeout: 30000 })
    await expect.poll(() => page.evaluate(() => (window as any).__qa77Inputs.length)).toBeGreaterThan(0)
    const inputs = await page.evaluate(() => (window as any).__qa77Inputs)
    for (const input of inputs) {
      expect(input.sources['Target77.sol'].content).toBe(source)
      expect(Object.hasOwn(input.settings, 'evmVersion')).toBe(false)
    }
    expect(await readSavedFile(page, 'Target77.sol')).toBe(source)
    if (expected) await expect(notice).toHaveText(expected)
    else await expect(notice).toHaveCount(0)
    expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('evmVersion')).toBe(target.trim().toLowerCase() === 'tron' ? 'tron' : 'null')
    await expect(notice.locator('img, script')).toHaveCount(0)
    await info.attach('actual-compiler-input-and-feedback', { body: JSON.stringify({ locale, target, inputs, notice: expected ? await notice.textContent() : null }), contentType: 'application/json' })
  })
}
