import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureSidePanel, openAISettings } from './helpers'

async function openHistory (page: Page) {
  await openAISettings(page)
  // Settings was opened only to await the lazy Chat tree. Close it through
  // its real control before accessing history below; never force a covered click.
  const settings = page.locator('#ai-panel .ai-topset-wrapper .ant-collapse-header')
  if (await settings.getAttribute('aria-expanded') === 'true') await settings.click()
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  const toggle = page.locator('[data-id="aiTaskHistoryToggle"]')
  await expect(toggle).toBeVisible()
  if (!await page.locator('[data-id="aiTaskTimeline"]').getAttribute('open').then(x => x !== null)) await toggle.click()
  for (const name of ['QA255-owned', 'QA255-foreign']) {
    const record = page.locator('[data-id="aiTaskTimeline"] details[data-task-status="failed"]').filter({ hasText: new RegExp(name) })
    await expect(record).toHaveCount(1)
    if (await record.getAttribute('open') === null) await record.locator(':scope > summary').click()
  }
}

test('QA250 #255 deployed host network guard survives the real task store and reload; foreign identical text stays raw @gate', async ({ page }, info) => {
  await blockCompilerSources(page); await gotoHome(page)
  await ensureSidePanel(page, 'udapp', '#selectExEnvOptions')
  await page.locator('#selectExEnvOptions').selectOption('vm-tron')
  await expect.poll(() => page.locator('#txorigin').inputValue()).not.toBe('')
  await openAISettings(page)
  const before = await page.locator('[data-shared="txLoggerDebugButton"]').count()
  // Browser-host integration fixture, not a model or real wallet integration:
  // invoke the actual Chat guard against the actual read-only VM environment.
  // Persist through the real store rather than replacing the history UI state.
  const evidence = await page.evaluate(async () => {
    const input = document.querySelector('.textarea-wrapper textarea') as any
    const key = input && Object.keys(input).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))
    let fiber = key ? input[key] : null; let chat: any
    for (let i = 0; fiber && i < 100; i++, fiber = fiber.return) if (typeof fiber.stateNode?._executeAiTool === 'function') { chat = fiber.stateNode; break }
    if (!chat) throw Error('Chat host is not mounted')
    const old = chat._activeAiToolContext
    let result: any
    try { chat._activeAiToolContext = { expectedNetwork: 'nile' }; result = await chat._executeAiTool('replay_recording', { path: 'qa255-never-executed.json' }) } finally { chat._activeAiToolContext = old }
    if (result.ok !== false || result.code !== 'NOT_READY' || !result.data?.taskNetworkGuard) throw Error('Actual local network blocker not produced')
    for (const owned of [true, false]) {
      const taskId = owned ? 'QA255-owned' : 'QA255-foreign'
      const next = JSON.parse(JSON.stringify(result)); if (!owned) delete next.data
      await chat._aiTaskStore.recordEvent({ type: 'task.started', task: { taskId, goal: taskId, workspace: 'qa255-owned-fixture', status: 'failed', createdAt: 1, updatedAt: 1 } })
      await chat._aiTaskStore.recordEvent({ type: 'step.failed', taskId, stepId: 'network', toolName: 'replay_recording', status: 'failed', result: next })
    }
    const snapshot = await chat._aiTaskStore.flush()
    await new Promise<void>(resolve => chat.setState({ aiTaskHistory: snapshot.tasks }, resolve))
    return { result, stored: snapshot.tasks.filter((x: any) => x.task.taskId.startsWith('QA255-')) }
  })
  expect(evidence.result.summary).toBe('This task requires nile, but the verified network is vm. Nothing was sent.')
  const copy = { en: evidence.result.summary, 'zh-CN': '此任务需要 nile，但已验证的网络为 vm。未发送任何交易。', 'zh-TW': '此任務需要 nile，但已驗證的網路為 vm。未傳送任何交易。' }
  for (const [locale, reload] of [['zh-CN', false], ['zh-TW', true], ['en', true]] as const) {
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
    if (reload) { await page.reload({ waitUntil: 'domcontentloaded' }); await gotoHome(page) }
    await openHistory(page)
    const owned = page.locator('[data-id="aiTaskTimeline"] details[data-task-status="failed"]').filter({ hasText: /QA255-owned/ })
    const foreign = page.locator('[data-id="aiTaskTimeline"] details[data-task-status="failed"]').filter({ hasText: /QA255-foreign/ })
    await expect(owned.locator('[data-id="aiTaskStepSummary"]')).toHaveText(copy[locale])
    await expect(owned.locator('[data-id="aiTaskStepNextAction"]')).toBeVisible()
    await expect(foreign.locator('[data-id="aiTaskStepSummary"]')).toHaveText(evidence.result.summary)
    await expect(foreign.locator('[data-id="aiTaskStepNextAction"]')).toHaveCount(0)
  }
  expect(await page.locator('[data-shared="txLoggerDebugButton"]').count()).toBe(before)
  await info.attach('owned-and-foreign-network-history', { body: JSON.stringify(evidence), contentType: 'application/json' })
})
