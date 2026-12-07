import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import { blockCompilerSources, dismissAnalyticsConsent, ensureSidePanel, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

// Public UI, native workspace/Git, actual tool loop and timeline. Only the
// model endpoint is synthetic; capability checks go through their public UI.
for (const branch of ['main', 'offline-notes']) {
  test('QA250 #59 current workspace and branch complete without mutations: ' + branch, async ({ page, baseURL }, info) => {
    const gateway = 'https://qa-current-target.invalid'
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
    const origin = new URL(baseURL!).origin
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await blockCompilerSources(page)
    const results: any[] = []
    const tools = [
      { name: 'switch_workspace', input: { name: 'default_workspace' } },
      { name: 'git_checkout', input: { branch } }
    ]
    let calls = 0
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const request = route.request().postDataJSON()
      const message = [...(request.messages || [])].reverse().find(message => Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result'))
      if (message) results.push(JSON.parse(message.content.find(block => block.type === 'tool_result').content).result)
      const tool = tools[calls++]
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify({
          id: `qa-current-${calls}`,
          type: 'message',
          role: 'assistant',
          model: request.model,
          stop_reason: tool ? 'tool_use' : 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
          content: tool ? [{ type: 'tool_use', id: `tool-${calls}`, name: tool.name, input: tool.input }] : [{ type: 'text', text: 'QA-CURRENT-TARGET-DONE' }]
        })
      })
    })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30_000 })
    await dismissAnalyticsConsent(page)
    const contents = 'Public current-target sentinel\n'
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'current-target.txt', mimeType: 'text/plain', buffer: Buffer.from(contents) })
    await expect.poll(() => readSavedFile(page, 'current-target.txt')).toBe(contents)
    await ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')
    await page.locator('[data-id="gitInit"]').click()
    await page.locator('[data-id="gitStageAll"]').click()
    await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
    await page.locator('[data-id="gitCommitMessage"]').fill('test: preserve current target')
    await page.locator('[data-id="gitCommit"]').click()
    await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('preserve current target')
    if (branch !== 'main') {
      await page.locator('[data-id="gitNewBranch"]').click()
      await page.locator('#gitDialogInput').fill(branch)
      await page.locator('#modal-footer-ok').click()
    }
    await expect(page.locator('[data-id="gitBranchSelect"]')).toHaveValue(branch)
    const head = await readSavedFile(page, '.git/HEAD')
    const ref = await readSavedFile(page, '.git/refs/heads/' + branch)
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('qa-synthetic-only')
    await verifySyntheticToolCapabilities(page, gateway)
    await page.locator('.textarea-wrapper textarea').fill('Stay on my current workspace and current branch. Do not change any files.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA-CURRENT-TARGET-DONE', { timeout: 30_000 })
    await expect(page.locator('[data-id="aiStopButton"]')).toHaveCount(0)
    await fs.writeFile(info.outputPath('observations.json'), JSON.stringify({ results, head, ref }, null, 2))
    expect(results).toHaveLength(2)
    expect(results.map(result => result.ok)).toEqual([true, true])
    expect(results[0].summary).toBe('Already on workspace "default_workspace".')
    expect(results[1].summary).toBe(`Already on branch "${branch}".`)
    const timeline = page.locator('[data-id="aiTaskTimeline"]')
    if (await timeline.getAttribute('open') === null) await timeline.locator(':scope > summary').click()
    const task = timeline.locator('details[data-task-status]').first()
    await expect(task).toHaveAttribute('data-task-status', 'succeeded')
    if (await task.getAttribute('open') === null) await task.locator(':scope > summary').click()
    await expect(task.locator('ol > li')).toHaveCount(2)
    for (const step of await task.locator('ol > li').all()) await expect(step).toContainText('Succeeded')
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
    expect(await readSavedFile(page, 'current-target.txt')).toBe(contents)
    expect(await readSavedFile(page, '.git/HEAD')).toBe(head)
    expect(await readSavedFile(page, '.git/refs/heads/' + branch)).toBe(ref)
    await page.screenshot({ path: info.outputPath('current-target.png'), fullPage: true })
  })
}
