import { test, expect } from '@playwright/test'
import { dismissWelcomeModal, getEditorText, readSavedFile, useBuiltinCompiler } from './helpers'

const encodePayload = (value: string) => encodeURIComponent(Buffer.from(value, 'utf8').toString('base64'))

test.describe('External-tool deep links', () => {
  test('TC-DL-001 @gate: percent-encoded UTF-8 source opens without corruption', async ({ page }) => {
    const source = [
      '// SPDX-License-Identifier: MIT',
      'pragma solidity ^0.8.0;',
      'contract UnicodeToken {',
      '  string public name = unicode"héllo 日本語 🌍";',
      '  // URL tooling must be allowed to encode Base64 characters such as + and /.',
      '}'
    ].join('\n')
    const payload = encodePayload(source)

    await page.goto(`/#code=${payload}`, { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)

    await page.locator('#workspacesSelect').waitFor({ state: 'visible', timeout: 30_000 })
    await expect(page.locator('#workspacesSelect')).toHaveValue('code-sample')
    await page.locator('#input').waitFor({ state: 'visible', timeout: 30_000 })
    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toBe(source)
  })

  test('TC-DL-004 @gate: a deep link replaces the restored workspace in the explorer', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await page.locator('#workspacesSelect').waitFor({ state: 'visible', timeout: 30_000 })
    await expect(page.locator('#workspacesSelect')).toHaveValue('default_workspace')

    const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract PersistedWorkspaceLink {}\n'
    const remappings = 'fixture/=fixture@1.2.3/\n'
    await page.goto(`/#code=${encodePayload(source)}&remaps=${encodePayload(remappings)}`, { waitUntil: 'domcontentloaded' })
    await page.reload({ waitUntil: 'domcontentloaded' })

    const workspace = page.locator('#workspacesSelect')
    await workspace.waitFor({ state: 'visible', timeout: 30_000 })
    await expect(workspace).toHaveValue('code-sample')
    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toBe(source)
    await expect.poll(() => readSavedFile(page, 'remappings.txt'), { timeout: 15_000 }).toBe(remappings)

    const activeTabId = await page.locator('remix-tab[active]').getAttribute('id')
    const contractName = activeTabId && activeTabId.match(/(contract-[a-f0-9]{10}\.sol)$/)?.[1]
    expect(contractName).toBeTruthy()
    await expect(page.locator(`[data-id="treeViewLitreeViewItem${contractName}"]`)).toBeVisible()
    await expect(page.locator('[data-id="treeViewLitreeViewItemremappings.txt"]')).toBeVisible()
  })

  test('TC-DL-002 @gate: remaps deep link pins the dependency used by solc', async ({ page }) => {
    const source = [
      '// SPDX-License-Identifier: MIT',
      'pragma solidity ^0.8.0;',
      'import {Pinned} from "fixture/Pinned.sol";',
      'contract UsesPinned {',
      '  function value() external pure returns (uint256) { return Pinned.value(); }',
      '}'
    ].join('\n')
    const remappings = 'fixture/=fixture@1.2.3/\n'
    const requestedPackages: string[] = []

    await page.route('https://unpkg.com/**', async (route) => {
      requestedPackages.push(route.request().url())
      if (route.request().url().endsWith('/fixture@1.2.3/Pinned.sol')) {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain',
          body: [
            '// SPDX-License-Identifier: MIT',
            'pragma solidity ^0.8.0;',
            'library Pinned {',
            '  function value() internal pure returns (uint256) { return 233; }',
            '}'
          ].join('\n')
        })
        return
      }
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'unexpected unpinned import' })
    })

    await page.goto(`/#code=${encodePayload(source)}&remaps=${encodePayload(remappings)}`, { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)

    await page.locator('#workspacesSelect').waitFor({ state: 'visible', timeout: 30_000 })
    await expect.poll(() => readSavedFile(page, 'remappings.txt'), { timeout: 15_000 }).toBe(remappings)
    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('UsesPinned', { timeout: 60_000 })

    expect(requestedPackages).toContainEqual(expect.stringContaining('/fixture@1.2.3/Pinned.sol'))
    expect(requestedPackages).not.toContainEqual(expect.stringMatching(/\/fixture\/Pinned\.sol$/))
  })

  test('TC-DL-003 @gate: percent-encoded URL imports keep their allowlist and load', async ({ page }) => {
    const target = 'https://raw.githubusercontent.com/tronweb3/TronIDE/main/contracts/Encoded.sol'
    const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract EncodedUrl {}\n'
    let requests = 0
    await page.route(target, async (route) => {
      requests++
      await route.fulfill({ status: 200, contentType: 'text/plain', body: source })
    })

    await page.goto(`/#url=${encodeURIComponent(target)}`, { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)

    await page.locator('#workspacesSelect').waitFor({ state: 'visible', timeout: 30_000 })
    await expect(page.locator('#workspacesSelect')).toHaveValue('code-sample')
    await page.locator('#input').waitFor({ state: 'visible', timeout: 30_000 })
    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toBe(source)
    expect(requests).toBe(1)
  })

  test('TC-DL-004 @gate: oversized embedded source is rejected with import guidance', async ({ page }) => {
    const source = 'a'.repeat((32 * 1024) + 1)

    await page.goto(`/#code=${encodePayload(source)}`, { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)

    await expect(page.locator('#modal-title-h6')).toHaveText('Unable to import source', { timeout: 15_000 })
    await expect(page.locator('#modal-body-id')).toContainText('Deep links accept up to 32 KiB of decoded source')
    await expect(page.locator('#modal-body-id')).toContainText('Import the contract from GitHub or GitHub Gist instead')
    await expect(page.locator('#workspacesSelect option[value="code-sample"]')).toHaveCount(0)
  })

  test('TC-DL-005 @gate: a successful import consumes source parameters and does not replay after workspace switch', async ({ page }) => {
    const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract OneShotDeepLink {}\n'
    await page.goto(`/#code=${encodePayload(source)}&deployProxy=true&version=builtin`, { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)

    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toBe(source)
    await expect.poll(() => page.url()).not.toContain('code=')
    expect(page.url()).toContain('deployProxy=true')
    expect(page.url()).toContain('version=builtin')

    const workspace = page.locator('#workspacesSelect')
    await page.locator('[data-id="workspaceCreate"]').click()
    const workspaceName = page.locator('input[data-id="modalDialogCustomPromptTextCreate"]')
    await workspaceName.waitFor({ state: 'visible', timeout: 5_000 })
    await workspaceName.fill('after-deep-link')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
    await expect(workspace).toHaveValue('after-deep-link', { timeout: 15_000 })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(workspace).toHaveValue('after-deep-link', { timeout: 30_000 })
  })

  test('TC-DL-006 @gate: changing the code hash in an open tab imports the new source without reload', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await dismissWelcomeModal(page)
    await page.locator('#workspacesSelect').waitFor({ state: 'visible', timeout: 30_000 })

    const first = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract SameTabFirst {}\n'
    const second = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract SameTabSecond {}\n'
    await page.evaluate((payload) => { window.location.hash = `code=${payload}` }, encodePayload(first))
    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toBe(first)
    await expect.poll(() => page.url()).not.toContain('code=')

    await page.evaluate((payload) => { window.location.hash = `code=${payload}` }, encodePayload(second))
    await expect.poll(() => getEditorText(page), { timeout: 15_000 }).toBe(second)
    await expect(page.locator('#workspacesSelect')).toHaveValue('code-sample')
    await expect.poll(() => page.url()).not.toContain('code=')
  })
})
