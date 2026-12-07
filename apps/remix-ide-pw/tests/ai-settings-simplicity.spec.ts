import { test, expect, Page } from '@playwright/test'
import { gotoHome, blockCompilerSources, openAIAdvancedSettings } from './helpers'

async function setChatState (page: Page, state: unknown) {
  await page.evaluate(async (nextState) => {
    const input = document.querySelector('.textarea-wrapper textarea') as any
    const reactKey = input && Object.keys(input).find((key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))
    let fiber = reactKey ? input[reactKey] : null
    for (let depth = 0; fiber && depth < 100; depth++, fiber = fiber.return) {
      if (fiber.stateNode && typeof fiber.stateNode.executeAiTool === 'function') {
        await new Promise<void>((resolve) => fiber.stateNode.setState(nextState, resolve))
        return
      }
    }
    throw new Error('Unable to locate the Chat component instance')
  }, state)
}

test('B05/O01: readable AI basics stay upfront; advanced settings disclose without losing values', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const advanced = page.locator('[data-id="aiAdvancedSettings"]')
  await expect(advanced).toHaveJSProperty('open', false)
  await expect(page.locator('[data-id="aiRoutePanel"]')).toBeHidden()
  await expect(page.locator('[data-id="aiApiKeyInput"]')).toBeVisible()
  await expect(page.locator('[data-id="aiContextSelect"]')).toBeVisible()
  await expect(page.locator('[data-id="aiWorkspaceActionsToggle"]')).toBeVisible()
  const contrast = await page.locator('[data-id="aiReviewModeStatus"]').evaluate(el => {
    const parse = (color: string) => color.match(/[\d.]+/g)!.map(Number)
    const chain: number[][] = []
    let node: Element | null = el
    while (node) { chain.push(parse(getComputedStyle(node).backgroundColor)); node = node.parentElement }
    let bg = [255, 255, 255]
    for (const c of chain.reverse()) { const a = c[3] ?? 1; bg = bg.map((v, i) => c[i] * a + v * (1 - a)) }
    const fg = parse(getComputedStyle(el).color)
    const luminance = (c: number[]) => c.slice(0, 3).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
    const a = luminance(fg); const b = luminance(bg)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  })
  expect(contrast).toBeGreaterThanOrEqual(4.5)
  const height = () => page.locator('.chat-set-content').evaluate(el => el.scrollHeight)
  const simpleHeight = await height()
  await openAIAdvancedSettings(page)
  await expect(page.locator('[data-id="aiCheckCapabilities"]')).toBeVisible()
  await expect(page.locator('[data-id="aiLocalMetricsPanel"]')).toBeVisible()
  const fullHeight = await height()
  expect(fullHeight).toBeGreaterThan(simpleHeight + 300)
  const budget = page.locator('[data-id="aiTokenBudgetInput"]')
  await budget.fill('12345')
  await advanced.locator(':scope > summary').press('Enter')
  await expect(advanced).toHaveJSProperty('open', false)
  await advanced.locator(':scope > summary').press('Space')
  await expect(budget).toHaveValue('12345')
  console.log(JSON.stringify({ contrast, simpleHeight, fullHeight }))
})

test('O02: identical task titles show their workspace and time, including legacy fallbacks', { tag: '@gate' }, async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  const records = ['qa-project-A', 'qa-project-B', ''].map((workspace, i) => ({
    task: { taskId: `origin-${i}`, goal: 'Compile this contract', status: 'failed', workspace, createdAt: i === 2 ? undefined : Date.UTC(2026, 9, i + 1) }, steps: [], artifacts: []
  }))
  await setChatState(page, { aiTaskHistory: records, activeKey: [] })
  await page.locator('[data-id="aiTaskHistoryToggle"]').click()
  const origin = page.locator('[data-id="aiTaskOrigin"]')
  await expect(origin).toHaveCount(3)
  await expect(origin.nth(0)).toHaveText('Unknown workspace · Unknown time')
  await expect(origin.nth(1)).toContainText('qa-project-B')
  await expect(origin.nth(2)).toContainText('qa-project-A')
  await expect(origin.nth(1).locator('time')).toHaveAttribute('datetime', '2026-10-02T00:00:00.000Z')
  await expect(origin.nth(2).locator('time')).toHaveAttribute('datetime', '2026-10-01T00:00:00.000Z')
  await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('zh-CN')
  await expect(origin.nth(0)).toHaveText('未知工作区 · 未知时间')
})
