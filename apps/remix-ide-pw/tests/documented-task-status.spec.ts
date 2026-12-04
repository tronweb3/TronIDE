import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'

test.use({ video: 'off' })
test('plain replies are not labelled as successful tool execution, while real outcomes remain intact', async ({ page }) => {
  await blockCompilerSources(page)
  await gotoHome(page)
  await page.locator('.ai-topset-wrapper .ant-collapse-header').click()
  // Historical records use the same renderer as newly completed tasks. This
  // fixture deliberately does not claim to run a model or execute a tool.
  await page.evaluate(() => {
    const input = document.querySelector('.textarea-wrapper textarea') as any
    const key = Object.keys(input).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))!
    for (let fiber = input[key]; fiber; fiber = fiber.return) {
      if (typeof fiber.stateNode?.executeAiTool !== 'function') continue
      const record = (id, status, steps = [], workflowResult = null) => ({
        task: { taskId: id, goal: id, source: 'chat', status, workspace: 'default_workspace', createdAt: Date.now() }, steps, artifacts: [], workflowResult
      })
      fiber.stateNode.setState({
        aiTaskHistory: [
          record('Plain reply', 'succeeded'),
          record('Read-only reply', 'succeeded', [{ stepId: 'read', toolName: 'read_file', status: 'succeeded' }]),
          record('Workflow completed', 'succeeded', [{ stepId: 'read', toolName: 'read_file', status: 'succeeded' }], { workflowId: 'fixture', status: 'completed' }),
          record('Provider failed', 'failed'),
          record('Cancelled request', 'cancelled'),
          record('Incomplete workflow', 'succeeded', [], { workflowId: 'fixture', status: 'incomplete' })
        ]
      })
      return
    }
    throw new Error('Chat component not found')
  })
  const timeline = page.locator('[data-id="aiTaskTimeline"]')
  await timeline.locator(':scope > summary').click()
  await timeline.locator('[data-id="aiTaskShowOlder"]').click()
  const summary = (goal: string) => timeline.locator('details > summary').filter({ hasText: goal })
  await expect(summary('Plain reply')).toContainText('Reply finished')
  await expect(summary('Plain reply')).not.toContainText('Succeeded')
  await expect(summary('Read-only reply')).toContainText('Reply finished')
  await expect(summary('Workflow completed')).toContainText('Succeeded')
  await expect(summary('Provider failed')).toContainText('Failed')
  await expect(summary('Cancelled request')).toContainText('Cancelled')
  await expect(summary('Incomplete workflow')).toContainText('Incomplete')
})
