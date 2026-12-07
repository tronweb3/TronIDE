import { test, expect } from '@playwright/test'
import { gotoHome, ensureFilePanel, ensureSidePanel, useBuiltinCompiler, setEditorText, readSavedFile } from './helpers'

const approved = 'https://raw.githubusercontent.com/qa250/diagnostics/main/Dep.sol'
const denied = 'https://unapproved.invalid/Dep.sol'
const dependency = 'pragma solidity ^0.8.0; contract Dep {}'
for (const [kind, reason] of [
  ['policy', 'Compiler URL imports require an approved GitHub HTTPS host.'],
  ['size', 'Import exceeds 2097152 bytes.'],
  ['redirect', 'Compiler redirect must resolve to an approved GitHub HTTPS host.'],
  ['invalid UTF-8', 'Import source is not valid UTF-8 encoded data. Convert the file to UTF-8 and retry.']
]) {
  test(`QA250 #76 compiler panel explains ${kind} import failure and explicit retry recovers`, async ({ page }, info) => {
    const initial = kind === 'policy' ? denied : approved
    const source = `pragma solidity ^0.8.0; import "${initial}"; contract Diagnostics76 is Dep {}`
    let recover = false; const requests: string[] = []
    if (kind === 'redirect') {
      // Playwright routing handles only the first URL of a redirect chain.
      // Inject the final-URL response boundary instead of issuing a real
      // request to the reserved invalid host; production validation/UI run.
      await page.addInitScript(({ approved, denied }) => {
        const original = window.fetch.bind(window)
        window.fetch = async (...args) => {
          const response = await original(...args)
          if (response.url === approved && response.headers.get('x-qa-final-url') === 'denied') Object.defineProperty(response, 'url', { value: denied })
          return response
        }
      }, { approved, denied })
    }
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route(denied, route => {
      requests.push(route.request().url())
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: dependency })
    })
    await page.route(approved, route => {
      requests.push(route.request().url())
      if (recover) return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: dependency })
      if (kind === 'redirect') return route.fulfill({ headers: { 'x-qa-final-url': 'denied', 'access-control-expose-headers': 'x-qa-final-url', 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: dependency })
      if (kind === 'size') return route.fulfill({ headers: { 'content-length': '2097153', 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: 'x'.repeat(2097153) })
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain; charset=utf-8', body: Buffer.from('// café\n' + dependency, 'latin1') })
    })
    try {
      await gotoHome(page); await ensureFilePanel(page)
      await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Diagnostics76.sol', mimeType: 'text/plain', buffer: Buffer.from(source) })
      await page.locator('[data-id="treeViewLitreeViewItemDiagnostics76.sol"]').click()
      await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await useBuiltinCompiler(page)
      if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
      await page.locator('[data-id="compilerContainerCompileBtn"]').click()
      const diagnostic = page.locator('[data-id="rendererSource"]').filter({ hasText: reason })
      await expect(diagnostic).toBeVisible()
      await expect(page.locator('[data-id="compiledContracts"]')).toHaveCount(0)
      if (kind === 'policy') expect(requests).toEqual([])
      else expect(requests).toContain(approved)
      await info.attach('visible-import-reason', { body: JSON.stringify({ kind, requests: [...requests], text: await diagnostic.textContent() }), contentType: 'application/json' })
      recover = true
      if (kind === 'policy') {
        const fixed = source.replace(denied, approved)
        await setEditorText(page, fixed); await page.keyboard.press('ControlOrMeta+s')
        await expect.poll(() => readSavedFile(page, 'Diagnostics76.sol')).toBe(fixed)
      }
      await page.locator('[data-id="compilerContainerCompileBtn"]').click()
      await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Diagnostics76', { timeout: 30000 })
      expect(requests).toContain(approved)
    } finally {
      await info.attach('import-request-log', { body: JSON.stringify({ kind, recover, requests }), contentType: 'application/json' })
    }
  })
}

for (const variant of ['declared Latin-1', 'UTF-8 BOM override']) {
  test(`QA250 #76 ${variant} import matches native XHR text and compiles exact Unicode`, async ({ page }, info) => {
    const text = variant === 'declared Latin-1' ? 'café €' : '界 café €'
    const source = `pragma solidity ^0.8.0; contract Dep { function text() external pure returns(string memory) { return unicode"${text}"; } }`
    const bytes = variant === 'declared Latin-1' ? Buffer.from(source.replace('€', '\x80'), 'latin1') : Buffer.from('\ufeff' + source, 'utf8')
    const requests: string[] = []
    await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
    await page.route(approved, route => {
      requests.push(route.request().method())
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain; charset=iso-8859-1', body: bytes })
    })
    await gotoHome(page)
    const xhrText = await page.evaluate(url => new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open('GET', url)
      xhr.onload = () => resolve(xhr.responseText); xhr.onerror = () => reject(new Error('XHR oracle failed')); xhr.send()
    }), approved)
    expect(xhrText).toBe(source)
    await info.attach('native-xhr-oracle', { body: JSON.stringify({ variant, xhrText, encoding: 'iso-8859-1', rawBytes: bytes.length }), contentType: 'application/json' })
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'Encoding76.sol', mimeType: 'text/plain', buffer: Buffer.from(`pragma solidity ^0.8.0; import "${approved}"; contract Encoding76 is Dep {}`) })
    await page.locator('[data-id="treeViewLitreeViewItemEncoding76.sol"]').click()
    await ensureSidePanel(page, 'solidity', '[data-id="compilerContainerCompileBtn"]'); await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('Encoding76', { timeout: 30000 })
    await expect.poll(() => readSavedFile(page, '.deps/https/raw.githubusercontent.com/qa250/diagnostics/main/Dep.sol')).toBe(xhrText)
    expect(requests.length).toBeGreaterThanOrEqual(2)
  })
}
