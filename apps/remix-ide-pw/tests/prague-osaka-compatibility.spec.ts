import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { dismissWelcomeModal, ensureSidePanel, expandRunModule, useBuiltinCompiler } from './helpers'

test.describe('Prague and Osaka compatibility', () => {
  for (const [locale, title, notice] of [
    ['en', 'Protocol compatibility', 'Protocol checks are unavailable in the local VM; connect to a TRON node to check compatibility.'],
    ['zh-CN', '协议兼容性', '本地 VM 不支持协议兼容性检测，请连接 TRON 节点后查看。'],
    ['zh-TW', '協議相容性', '本機 VM 不支援協議相容性檢測，請連線至 TRON 節點後查看。']
  ]) {
    test(`TC-PROTOCOL-002: both VM profiles show only one notice (${locale})`, { tag: '@gate' }, async ({ page }, testInfo) => {
      await page.addInitScript(language => localStorage.setItem('tronide.locale', language), locale)
      await page.goto('/')
      await dismissWelcomeModal(page)
      await page.locator('#icon-panel div[plugin="udapp"]').click()
      const card = page.locator('[data-id="protocolCapabilitiesCard"]')
      const disclosure = card.locator('[data-id="protocolCompatibilityDetails"]')
      await expect(disclosure).not.toHaveAttribute('open', '')
      await expect(card).toHaveText(title, { useInnerText: true })
      await disclosure.locator('summary').focus()
      await page.keyboard.press('Enter')
      for (const profile of ['vm-tron', 'vm-tron-node']) {
        await page.locator('#selectExEnvOptions').selectOption(profile)
        await expect(page.locator('[data-id="protocolVmNotice"]')).toHaveText(notice)
        await expect(card).toBeVisible()
        expect((await card.innerText()).replace(/\s+/g, ' ').trim()).toBe(`${title} ${notice}`)
        await expect(card.locator('button:visible, .badge:visible')).toHaveCount(0)
        await expect(card.locator('[data-id="protocolExecutionPaths"], [data-id="protocolConditionalCapabilities"]')).toHaveCount(0)
      }
      await card.screenshot({ path: testInfo.outputPath(`vm-${locale}.png`) })
    })
  }

  test('TC-PROTOCOL-003: node diagnostics expand, export and recover without leaking into VM', { tag: '@gate' }, async ({ page }, testInfo) => {
    // Entirely synthetic, read-only provider: no wallet signing or real RPC.
    await page.addInitScript(() => {
      const scope = window as any
      const state = scope.__protocolFixture = { fail: false, probes: 0 }
      const block = { blockID: '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc', block_header: { raw_data: { number: 7000, timestamp: 1 } } }
      const fullNode = { host: 'https://protocol-fixture.invalid', headers: {}, request: async () => ({}) }
      const trx = new Proxy({
        getBlock: async () => block,
        getCurrentBlock: async () => block,
        getBalance: async () => 10000000,
        getAccount: async () => ({ balance: 10000000 }),
        getNodeInfo: async () => ({ configNodeInfo: { codeVersion: 'FixtureNode-1' }, machineInfo: { javaVersion: '17' }, block: '7000' }),
        getChainParameters: async () => {
          state.probes++
          if (state.fail) throw new Error('Synthetic node unavailable')
          return [{ key: 'getAllowTvmPrague', value: 1 }, { key: 'getAllowTvmOsaka', value: 0 }]
        },
        getBandwidthPrices: async () => '0:1000',
        getEnergyPrices: async () => '0:100'
      }, { get: (target, key) => key in target ? (target as any)[key] : async () => undefined })
      scope.tronWeb = new Proxy({
        ready: true,
        defaultAddress: { base58: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', hex: '410000000000000000000000000000000000000000' },
        fullNode, solidityNode: fullNode, eventServer: fullNode, trx,
        setHeader: () => {},
        transactionBuilder: { estimateEnergy: async () => ({ energy_required: 1 }) },
        address: { toHex: (value: string) => value, fromHex: (value: string) => value },
        isAddress: () => true
      }, { get: (target, key) => key in target ? (target as any)[key] : () => undefined })
      scope.tronLink = { ready: true, tronWeb: scope.tronWeb, request: async () => [scope.tronWeb.defaultAddress.base58], on: () => {}, removeListener: () => {} }
    })
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await page.locator('#selectExEnvOptions').selectOption('injected')
    const card = page.locator('[data-id="protocolCapabilitiesCard"]')
    const details = card.locator('[data-id="protocolCompatibilityDetails"]')
    const prague = card.locator('[data-id="protocolPragueStatus"]')
    await expect(prague).toHaveText('Active')
    await expect(card.locator('[data-id="protocolOsakaStatus"]')).toHaveText('Inactive')
    await expect(card.locator('[data-id="protocolVmNotice"]')).toBeHidden()
    await expect(details).not.toHaveAttribute('open', '')
    await expect(prague).toBeHidden()
    await expect(card.getByRole('button', { name: 'Refresh', exact: true })).toBeHidden()
    const exportButton = card.getByRole('button', { name: 'Export compatibility report' })
    await expect(exportButton).toBeHidden()
    await card.screenshot({ path: testInfo.outputPath('node-summary.png') })
    await details.locator('summary').focus()
    await page.keyboard.press('Enter')
    await expect(exportButton).toBeVisible()
    await expect(card.locator('[data-id="protocolNodeVersion"]')).toHaveText('FixtureNode-1')
    await expect(card.locator('[data-id="protocolExecutionPaths"], [data-id="protocolConditionalCapabilities"]')).toHaveCount(0)
    await card.screenshot({ path: testInfo.outputPath('node-diagnostics.png') })

    // A failed lazy report load must give feedback and allow a clean retry;
    // neither the RPC snapshot nor the deployment gate is replaced.
    let rejectReport = true
    let downloads = 0
    page.on('download', () => { downloads++ })
    await page.route('**/protocol-diagnostics.*.js', route => rejectReport ? route.abort() : route.continue())
    await exportButton.click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'Unable to load tools. Try again.' })).toBeVisible()
    expect(downloads).toBe(0)
    rejectReport = false
    const downloadPromise = page.waitForEvent('download')
    await exportButton.click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toBe('tronide-protocol-diagnostics.json')
    const report = JSON.parse(await readFile((await download.path())!, 'utf8'))
    expect(report.protocol.prague.status).toBe('active')
    expect(report.protocol.osaka.status).toBe('inactive')
    expect(report.environment.provider).toBe('injected')
    expect(report.environment.endpoint).toBe('https://protocol-fixture.invalid')
    expect(report.node.codeVersion).toBe('FixtureNode-1')
    expect(report.node.javaVersion).toBe('17')
    expect(report.protocol.executionPaths.map((item: any) => item.verification)).toEqual(['not-verified', 'not-verified', 'not-verified'])

    await page.evaluate(() => { (window as any).__protocolFixture.fail = true })
    await card.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(prague).toHaveText('Unknown')
    await page.evaluate(() => { (window as any).__protocolFixture.fail = false })
    await card.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(prague).toHaveText('Active')

    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    await expect(card.locator('[data-id="protocolVmNotice"]')).toBeVisible()
    await expect(card.locator('[data-id="protocolNetworkContent"]')).toBeHidden()
    await page.locator('#selectExEnvOptions').selectOption('injected')
    await expect(prague).toHaveText('Active')
    // Background probes and provider changes must not override the user's
    // disclosure choice. It closes only when explicitly toggled.
    await expect(details).toHaveAttribute('open', '')
    await details.locator('summary').focus()
    await page.keyboard.press('Space')
    await expect(exportButton).toBeHidden()
  })

  for (const [locale, placeholder] of [['en', 'Snapshot name'], ['zh-CN', '快照名称'], ['zh-TW', '快照名稱']]) {
    test(`TC-PROTOCOL-004: narrow deployment tools keep readable labels and separated controls (${locale})`, async ({ page }, testInfo) => {
      await page.addInitScript(language => localStorage.setItem('tronide.locale', language), locale)
      await page.goto('/')
      await dismissWelcomeModal(page)
      // Close the unrelated AI panel before resizing: its resize listener
      // otherwise hides the side panel after the initial visibility check.
      if (await page.locator('#ai-panel').isVisible()) {
        await page.locator('[data-id="headerToggleAiPanel"]').click()
        await expect(page.locator('#ai-panel')).toBeHidden()
      }
      await page.locator('#icon-panel div[plugin="udapp"]').click()
      const snapshotCard = page.locator('[data-id="vmSnapshotsCard"]')
      await expandRunModule(page, 'vmSnapshotsCard')
      const input = snapshotCard.locator('[data-id="vmSnapshotLabel"]')
      await expect(input).toHaveAttribute('placeholder', placeholder)
      await expect(input).toHaveAccessibleName(placeholder)
      for (const viewport of [{ width: 1280, height: 900 }, { width: 360, height: 900 }]) {
        await page.setViewportSize(viewport)
        // Ensure the requested panel is open through the real UI.
        await ensureSidePanel(page, 'udapp', '[data-id="vmSnapshotLabel"]')
        await input.scrollIntoViewIfNeeded()
        const metrics = await snapshotCard.evaluate(card => {
          const box = (selector: string) => {
            const el = card.querySelector(selector) as HTMLElement
            const rect = el.getBoundingClientRect()
            return { x: rect.x, right: rect.right, y: rect.y, bottom: rect.bottom, height: rect.height, lineHeight: parseFloat(getComputedStyle(el).lineHeight), scrollWidth: el.scrollWidth, width: el.clientWidth }
          }
          return { card: card.getBoundingClientRect().toJSON(), input: box('input'), save: box('[data-id="vmSnapshotCreate"]'), import: box('[data-id="vmSnapshotImportButton"]') }
        })
        expect(metrics.save.y).toBeGreaterThanOrEqual(metrics.input.bottom + 6)
        expect(metrics.import.x).toBeGreaterThanOrEqual(metrics.save.right + 6)
        for (const control of [metrics.input, metrics.save, metrics.import]) {
          expect(control.x).toBeGreaterThanOrEqual(metrics.card.x)
          expect(control.right).toBeLessThanOrEqual(metrics.card.right)
          expect(control.scrollWidth).toBeLessThanOrEqual(control.width + 1)
        }
        // A one-line button plus vertical padding; not the old three-line
        // "Save / VM / state" column squeezed beside the input.
        expect(metrics.save.height).toBeLessThan(metrics.save.lineHeight * 2)
        await snapshotCard.screenshot({ path: testInfo.outputPath(`snapshots-${locale}-${viewport.width}.png`) })
        for (const id of ['transactionHistoryCard', 'zkTeachingCard']) {
          const card = page.locator(`[data-id="${id}"]`)
          await card.scrollIntoViewIfNeeded()
          expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
          expect(await card.evaluate(el => {
            const header = el.firstElementChild!
            const [title, actions] = Array.from(header.children).map(child => child.getBoundingClientRect())
            return actions.left >= title.right || actions.top >= title.bottom
          })).toBe(true)
        }
      }
    })
  }

  test('TC-PROTOCOL-005: VM snapshot controls still save, download and import in a narrow panel', async ({ page }) => {
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await page.locator('#selectExEnvOptions').selectOption('vm-tron')
    const card = page.locator('[data-id="vmSnapshotsCard"]')
    await expandRunModule(page, 'vmSnapshotsCard')
    await card.locator('[data-id="vmSnapshotLabel"]').fill('layout-regression')
    await card.locator('[data-id="vmSnapshotCreate"]').click()
    const row = card.locator('[data-id="vmSnapshotRow"]').filter({ hasText: 'layout-regression' })
    await expect(row).toHaveCount(1)
    await expect(card.locator('[data-id="vmSnapshotLabel"]')).toHaveValue('')
    const downloadPromise = page.waitForEvent('download')
    await row.locator('[data-id="vmSnapshotDownload"]').click()
    const download = await downloadPromise
    const path = (await download.path())!
    expect(JSON.parse(await readFile(path, 'utf8')).label).toBe('layout-regression')
    const acceptExpectedConfirmation = (message: string) => page.waitForEvent('dialog').then(async dialog => {
      const expectedConfirmation = { type: 'confirm', message }
      const actual = { type: dialog.type(), message: dialog.message() }
      if (actual.type === expectedConfirmation.type && actual.message === expectedConfirmation.message) {
        await dialog.accept()
      } else {
        await dialog.dismiss()
      }
      expect(actual).toEqual(expectedConfirmation)
    })
    const deletionConfirmed = acceptExpectedConfirmation('Delete snapshot "layout-regression"? This cannot be undone.')
    await Promise.all([deletionConfirmed, row.locator('[data-id="vmSnapshotDelete"]').click()])
    await expect(row).toHaveCount(0)
    const pickerPromise = page.waitForEvent('filechooser')
    await card.locator('[data-id="vmSnapshotImportButton"]').click()
    const picker = await pickerPromise
    const importConfirmed = acceptExpectedConfirmation('Restore this VM snapshot? Current contract cards and the Recorder journal will be cleared. Save the recording first if needed.')
    await Promise.all([importConfirmed, picker.setFiles(path)])
    await expect(row).toHaveCount(1)
    await card.locator('[data-id="vmSnapshotRefresh"]').click()
    await expect(row).toHaveCount(1)
    const history = page.locator('[data-id="transactionHistoryCard"]')
    await expandRunModule(page, 'transactionHistoryCard')
    await history.locator('[data-id="transactionHistoryRefresh"]').click()
    const dialogPromise = page.waitForEvent('dialog')
    const click = history.locator('[data-id="transactionHistoryClear"]').click()
    const dialog = await dialogPromise
    await dialog.dismiss()
    await click
    await expect(history.locator('[data-id="transactionHistoryList"]')).toContainText('No transactions in this environment')
  })

  test('TC-PROTOCOL-001: template seeds all files and VM deployment fails closed', { tag: '@gate' }, async ({ page }) => {
    await page.goto('/')
    await dismissWelcomeModal(page)
    await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })

    await page.locator('[data-id="workspaceCreate"]').click()
    const nameInput = page.locator('input[data-id="modalDialogCustomPromptTextCreate"]')
    await nameInput.waitFor({ state: 'visible', timeout: 5_000 })
    await nameInput.fill('protocol-compatibility')
    await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('prague-osaka-compatibility')
    await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()

    await expect(page.locator('select[data-id="workspacesSelect"]')).toHaveValue('protocol-compatibility', { timeout: 15_000 })
    await expect.poll(() => page.evaluate(() => {
      const fs = (window as any).remixFileSystem
      return [
        'contracts/P256Verifier.sol',
        'contracts/PragueHistory.sol',
        'tests/P256Verifier_test.sol',
        'README.md'
      ].filter((path) => fs.existsSync(`.workspaces/protocol-compatibility/${path}`))
    })).toHaveLength(4)
    await expect(page.locator('remix-tab[id$="P256Verifier.sol"]')).toBeVisible({ timeout: 15_000 })

    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('P256Verifier', { timeout: 30_000 })

    await page.locator('#icon-panel div[plugin="udapp"]').click()
    const card = page.locator('[data-id="protocolCapabilitiesCard"]')
    await expect(card).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('[data-id="protocolCompatibilityDetails"]')).not.toHaveAttribute('open', '')
    await expect(page.locator('[data-id="protocolVmNotice"]')).toBeHidden()
    await expect(page.locator('[data-id="protocolNetworkContent"]')).toBeHidden()

    await page.locator('#runTabView select[class^="contractNames"]').selectOption('P256Verifier')
    await page.locator('#runTabView button').filter({ hasText: /^Deploy$/ }).first().click()
    await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: 'Deployment blocked:' })).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toContainText('requires OSAKA')
    await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toBeVisible()
    await expect(page.locator('.instance, *[data-id^="instance"]')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => Boolean((window as any).__tronideLastDeployment))).toBe(false)

    // A later clean compilation replaces the incompatible artifact. The old
    // deployment error must disappear immediately rather than accusing the
    // newly selected contract of requiring Osaka until the next deploy click.
    await page.locator('.nav-item .title:has-text("Home"), .title:has-text("Home")').first().click()
    await page.locator('[data-id="landingDappStarterCard"]').click()
    await page.locator('[data-id="landingTemplateSelect"]').selectOption('simple-storage')
    await page.locator('#modal-footer-ok').click()
    await expect(page.locator('remix-tab[id$="SimpleStorage.sol"]')).toBeVisible({ timeout: 15_000 })

    await page.locator('#icon-panel div[plugin="solidity"]').click()
    await useBuiltinCompiler(page)
    await page.locator('[data-id="compilerContainerCompileBtn"]').click()
    await expect(page.locator('[data-id="compiledContracts"]')).toContainText('SimpleStorage', { timeout: 30_000 })

    await page.locator('#icon-panel div[plugin="udapp"]').click()
    await expect(page.locator('[data-id="protocolNetworkContent"]')).toBeHidden()
    await expect(page.locator('[data-id="protocolCapabilitiesMessage"]')).toBeHidden()

    await page.locator('#runTabView select[class^="contractNames"]').selectOption('SimpleStorage')
    await page.locator('#runTabView button').filter({ hasText: /^Deploy$/ }).first().click()
    await expect.poll(() => page.evaluate(() => (window as any).__tronideLastDeployment?.contractName)).toBe('SimpleStorage')
  })
})
