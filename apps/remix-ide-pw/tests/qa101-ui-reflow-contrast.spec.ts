import { test, expect } from '@playwright/test'
import { blockCompilerSources, ensureFilePanel, treeItem, ensureSidePanel, gotoHome } from './helpers'

test.beforeEach(async ({ page }) => {
  // These UI cases do not require compilation. Keep their CPU/network budget
  // separate from execution gates; no wallet or model credentials are used.
  await blockCompilerSources(page)
  await gotoHome(page)
})

test('QA101-UI-01: 320px reflow keeps wallet, notifications, workspace and AI reachable', async ({ page }) => {
  for (const width of [320, 360, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const controls = ['headerWorkspaceDropdown', 'headerInterfaceLanguage', 'headerToggleSidePanel', 'headerToggleBottomPanel', 'headerGithubConnect', 'headerWalletConnect', 'headerNotificationsButton']
    const boxes = []
    for (const id of controls) {
      const control = page.locator(`[data-id="${id}"]`)
      await expect(control).toBeVisible()
      const box = await control.boundingBox()
      expect(box, id).not.toBeNull()
      expect(box!.x, id).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width, id).toBeLessThanOrEqual(width)
      boxes.push(box!)
    }
    boxes.sort((a, b) => a.x - b.x)
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 1)
    // Only a duplicate AI entry disappears; the original activity-bar control
    // stays available and must actually toggle the panel.
    const ai = page.locator('[data-id="verticalIconsAiAssistantIcons"]')
    await expect(ai).toBeVisible()
    if (width <= 360) await expect(page.locator('[data-id="headerToggleAiPanel"]')).toBeHidden()
    else await expect(page.locator('[data-id="headerToggleAiPanel"]')).toBeVisible()
    const aiPanel = page.locator('[data-id="remixIdeAiPanel"]')
    const aiWasVisible = await aiPanel.isVisible()
    await ai.click()
    if (aiWasVisible) await expect(aiPanel).toBeHidden()
    else await expect(aiPanel).toBeVisible()
    await ai.click()
    await page.locator('[data-id="headerNotificationsButton"]').click()
    await expect(page.locator('[data-id="headerNotificationsPanel"]')).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-id="headerNotificationsPanel"]')).toBeHidden()
  }
  await page.locator('[data-id="headerWorkspaceDropdown"]').click()
  await expect(page.locator('[data-id="headerCreateWorkspace"]')).toBeInViewport()
  await page.keyboard.press('Escape')
})

test('QA101-UI-02: settings, sidebar and editor tabs retain readable contrast in every shipped theme', async ({ page }) => {
  await ensureFilePanel(page)
  if (await page.locator(treeItem('contracts')).getAttribute('aria-expanded') !== 'true') await page.locator(treeItem('contracts')).click()
  await page.locator(treeItem('contracts/1_Storage.sol')).click()
  await ensureSidePanel(page, 'settings', '[data-id="settingsTabThemePanel"]')
  await page.locator('[data-id="settingsStorage"] summary').click()
  const themes = {
    Dark: 'remix-dark',
    Light: 'remix-light',
    Midcentury: 'remix-midcentury',
    Black: 'remix-black',
    Cerulean: 'bootstrap-cerulean',
    Flatly: 'bootstrap-flatly',
    Spacelab: 'bootstrap-spacelab',
    Cyborg: 'bootstrap-cyborg'
  }
  const selectors = [
    '[data-id="sidePanelSwapitTitle"]', '#settingsTab h6',
    '[data-id="settingsTabGenerateContractMetadataLabel"]', '#settingsTab label[for="alwaysUseVM"]',
    '#settingsTab label[for="editorWrap"]', '[data-id="settingsTabThemeLabelDark"]', '[data-id="settingsStorage"] p',
    'remix-tabs remix-tab .title', 'remix-tabs .dropdownCaret', 'remix-tabs #dropdownMenu .listItems'
  ]
  const selectionContrast = async (selector: string) => page.locator(selector).evaluate(element => {
    const style = getComputedStyle(element)
    const rgb = (value: string) => (value.match(/[\d.]+/g) || []).map(Number).slice(0, 3)
    const luminance = (color: number[]) => color.map(value => { const n = value / 255; return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4 }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0)
    const marker = style.boxShadow.match(/rgba?\([^)]*\)/)?.[0]
    if (!marker) return 0
    const fg = luminance(rgb(marker))
    const bg = luminance(rgb(style.backgroundColor))
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
  })
  for (const [theme, filename] of Object.entries(themes)) {
    await page.locator(`[data-id="settingsTabThemeLabel${theme}"]`).click()
    // Selecting a radio is not proof its async stylesheet has been applied.
    await expect.poll(() => page.locator('#theme-link').getAttribute('href')).toContain(filename)
    await page.waitForFunction(name => { const link = document.querySelector('#theme-link') as HTMLLinkElement; return link?.sheet?.href?.includes(name) && link.sheet.cssRules.length > 0 }, filename)
    await page.locator('remix-tabs .dropdownCaret').click()
    await expect(page.locator('remix-tabs #dropdownMenu')).toBeVisible()
    await page.mouse.move(10, 400)
    // Theme/hover transitions are not the behavior under test.
    await page.waitForTimeout(500)
    const measurements = await page.locator(selectors.join(',')).evaluateAll(elements => {
      const rgb = (value: string) => (value.match(/[\d.]+/g) || []).map(Number)
      const luminance = (color: number[]) => color.slice(0, 3).map(channel => {
        const normalized = channel / 255
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
      }).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0)
      return elements.map(element => {
        const foreground = getComputedStyle(element).color
        let parent: Element | null = element
        let background = 'rgb(255, 255, 255)'
        while (parent) {
          const color = getComputedStyle(parent).backgroundColor
          const channels = rgb(color)
          if (channels.length === 3 || channels[3] === 1) { background = color; break }
          parent = parent.parentElement
        }
        const fg = luminance(rgb(foreground))
        const bg = luminance(rgb(background))
        return { text: element.textContent?.slice(0, 80), foreground, background, ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) }
      })
    })
    expect(measurements.length).toBeGreaterThanOrEqual(selectors.length)
    for (const measurement of measurements) expect(measurement.ratio, `${theme}: ${JSON.stringify(measurement)}`).toBeGreaterThanOrEqual(4.5)
    // A visible selection marker remains, and the actual menu still opens files.
    expect(await selectionContrast('remix-tabs #dropdownMenu .listItems.active'), theme + ': active menu indicator').toBeGreaterThanOrEqual(3)
    await page.locator('remix-tabs #dropdownMenu .listItems').filter({ hasText: /^\s*Home\s*$/ }).click()
    await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'home')
    await page.locator('remix-tabs remix-tab .title').filter({ hasText: '1_Storage.sol' }).click()
    await expect(page.locator('remix-tab[active]')).toHaveAttribute('id', 'default_workspace/contracts/1_Storage.sol')
    expect(await selectionContrast('remix-tab[active]'), theme + ': active tab indicator').toBeGreaterThanOrEqual(3)
  }
})

test('QA101-I18N: cached-wallet wait guidance switches between both Chinese locales', async ({ page }) => {
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  // Inject only a non-signing provider boundary, after normal first-use boot.
  // The public Reconnect action and actual wait card remain production UI.
  await page.evaluate(() => {
    const w = window as any
    w.tronWeb = {
      defaultAddress: { base58: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', hex: '41aa' },
      fullNode: { host: 'https://nile.trongrid.io', headers: {} },
      ready: true,
      trx: { getBlock: async () => ({ blockID: '0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc' }), getNodeInfo: async () => ({}) }
    }
    w.tronLink = { ready: true, tronWeb: w.tronWeb, request: () => new Promise(() => {}), on: () => {}, removeListener: () => {} }
  })
  // A cached account is reflected by the normal provider poll. Once connected,
  // the header button opens its menu rather than starting another connection.
  const wallet = page.locator('[data-id="headerWalletConnect"]')
  await expect(wallet).toHaveAttribute('aria-haspopup', 'menu')
  await expect(wallet).toContainText('Nile')
  await wallet.click()
  await page.locator('[data-id="headerWalletReconnect"]').click()
  const prompt = page.locator('[data-id="headerWalletConnectPrompt"]')
  await expect(prompt).toContainText('请确认扩展已解锁并正常响应。')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-TW')
  await expect(prompt).toContainText('請確認擴充功能已解鎖並正常回應。')
  await expect(prompt).not.toContainText('Confirm that the extension')
})
