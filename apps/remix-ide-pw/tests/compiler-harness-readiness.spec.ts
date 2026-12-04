import { test, expect } from '@playwright/test'
import { gotoHome, createFile, setEditorText, ensureSidePanel, useBuiltinCompiler } from './helpers'

test('@gate compiler preparation waits for the real builtin worker after a slow successful download', async ({ page }, info) => {
  test.setTimeout(90_000)
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  let downloads = 0
  let heldMs = 0
  await page.route('**/assets/js/soljson.js', async route => {
    downloads++
    const start = Date.now()
    await new Promise(resolve => setTimeout(resolve, 12_000))
    heldMs = Date.now() - start
    await route.continue()
  })
  await gotoHome(page)
  await createFile(page, 'SlowBuiltin.sol')
  await setEditorText(page, 'pragma solidity ^0.8.0; contract SlowBuiltin { function value() external pure returns(uint) { return 42; } }')
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  expect(downloads).toBe(1)
  expect(heldMs).toBeGreaterThanOrEqual(12_000)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('SlowBuiltin')
  await info.attach('slow-builtin-readiness', { body: JSON.stringify({ downloads, heldMs, scope: 'Real same-origin compiler bytes and worker; only transport latency is injected. No product timeout changed.' }), contentType: 'application/json' })
})
