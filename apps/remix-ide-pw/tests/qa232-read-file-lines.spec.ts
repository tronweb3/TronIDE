import { test, expect } from '@playwright/test'
import { gotoHome, readSavedFile } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'
import fs from 'node:fs'

const gateway = 'https://qa232-read-lines.invalid'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

for (const [label, separators] of [['LF', ['\n']], ['CR', ['\r']], ['CRLF', ['\r\n']], ['mixed', ['\n', '\r\n', '\r']], ['mixed-user-edit', ['\n', '\r\n', '\r']]] as const) {
  test(`QA232 I-11 @gate: ${label} search offsets yield exact editable source through the public AI tools`, async ({ page }, info) => {
    test.setTimeout(90000)
    const file = 'qa232-lines.txt'
    const laterUserEdit = label === 'mixed-user-edit'
    const rows = Array.from({ length: 601 }, (_, i) => `${i === 499 ? 'TARGET500' : 'LINE' + (i + 1)} 合约 ${'x'.repeat(40)}  `)
    const separator = (i: number) => separators[i % separators.length]
    const original = rows.map((line, i) => line + (i < 600 ? separator(i) : '')).join('')
    const expectedSnippet = rows[499] + separator(499) + rows[500]
    expect(original.length).toBeGreaterThan(20000)
    let phase = 'read'; let step = 0; let offset = 0; let snippet = ''
    const results: { id: string, ok: boolean, summary: string }[] = []
    const sentTools: { name: string, input: unknown }[] = []
    const save = () => fs.writeFileSync(info.outputPath('observations.json'), JSON.stringify({ label, offset, snippet, sentTools, results }, null, 2))
    // Only provider responses are synthetic. Upload, search, reads, approval,
    // editing, undo and persisted bytes use the actual deployed application.
    await page.route(gateway + '/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
      const request = route.request().postDataJSON()
      for (const message of request.messages || []) {
        if (!Array.isArray(message.content)) continue
        for (const block of message.content) {
          if (block.type !== 'tool_result' || results.some(item => item.id === block.tool_use_id)) continue
          const result = JSON.parse(block.content).result
          results.push({ id: block.tool_use_id, ok: result.ok, summary: result.summary })
          if (block.tool_use_id === 'read-0') offset = Number(result.summary.match(/\n\s+(\d+): TARGET500/)?.[1])
          if (block.tool_use_id === 'read-1' && result.summary.includes('\n')) snippet = JSON.parse(result.summary.slice(result.summary.indexOf('\n') + 1)).content
        }
      }
      const read = { name: 'read_file', input: { path: file, offset, limit: 2 } }
      const editTools = [{ name: 'edit_file', input: { path: file, old_string: snippet, new_string: snippet.replace('TARGET500', 'EDITED500') } }, read]
      const plan = phase === 'guard'
        ? [{ name: 'read_file', input: { path: file, offset: 1, limit: 1 } }, { name: 'undo_last_change', input: {} }]
        : phase === 'read'
          ? [{ name: 'search_workspace', input: { query: 'TARGET500', include: file } }, read]
          : laterUserEdit ? editTools : [...editTools, { name: 'undo_last_change', input: {} }]
      const tool = plan[step]
      if (tool) sentTools.push(tool)
      save()
      const content = tool ? [{ type: 'tool_use', id: `${phase}-${step++}`, name: tool.name, input: tool.input }] : [{ type: 'text', text: `QA232-${phase}-DONE` }]
      await route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: `${phase}-${step}`, type: 'message', role: 'assistant', model: request.model, content, stop_reason: tool ? 'tool_use' : 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }) })
    })
    await gotoHome(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(original) })
    await expect.poll(() => readSavedFile(page, file)).toBe(original)
    await page.locator('[data-id="aiBaseUrlInput"]').fill(gateway)
    await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-qa232-read-no-secret')
    // Default, unverified-model read-only path first; do not seed capabilities.
    await page.locator('.textarea-wrapper textarea').fill('Search qa232-lines.txt for TARGET500, then read two lines at the returned line number. Do not write yet.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    await expect(page.getByText('QA232-read-DONE').first()).toBeVisible({ timeout: 30000 })
    expect(results).toHaveLength(2)
    expect(results.every(item => item.ok)).toBe(true)
    expect(offset).toBe(500)
    expect(results[1].summary).toContain('lines 500-501 of 601')
    expect(snippet).toBe(expectedSnippet)
    await expect.poll(() => readSavedFile(page, file)).toBe(original)
    // Verify the documented write capability gate via its UI, then consume the
    // actual read result verbatim as old_string rather than reconstructing it.
    const settings = page.locator('.ai-topset-wrapper .ant-collapse-header')
    if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click()
    await verifySyntheticToolCapabilities(page, gateway)
    phase = 'edit'; step = 0
    await page.locator('.textarea-wrapper textarea').fill('Replace TARGET500 with EDITED500 in the exact two-line snippet, read it back, then undo this test edit.')
    await page.locator('.textarea-wrapper textarea').press('Enter')
    const editApproval = page.locator('.ant-modal-confirm').filter({ hasText: `Edit ${file}?` })
    await expect(editApproval).toBeVisible({ timeout: 30000 })
    await expect(editApproval.locator('[data-id="ai-tool-approval-body"]')).toContainText('EDITED500')
    expect(await readSavedFile(page, file)).toBe(original)
    await editApproval.locator('.ant-btn-primary').click()
    await expect.poll(() => readSavedFile(page, file)).toBe(original.replace('TARGET500', 'EDITED500'))
    if (laterUserEdit) {
      await expect(page.getByText('QA232-edit-DONE').first()).toBeVisible({ timeout: 30000 })
      expect(results).toHaveLength(4)
      expect(results.every(item => item.ok)).toBe(true)
      // Real keyboard input must invalidate original bytes before autosave;
      // neither read_file nor Undo may conceal or overwrite this new draft.
      const input = page.locator('[data-id="editorInput"] .ace_text-input')
      await input.focus()
      await input.press('ControlOrMeta+Home')
      await page.keyboard.type('USER ')
      phase = 'guard'; step = 0
      await page.locator('.textarea-wrapper textarea').fill('Read line one, then try undoing the earlier AI edit without losing my new typing.')
      await page.locator('.textarea-wrapper textarea').press('Enter')
      await expect(page.getByText('QA232-guard-DONE').first()).toBeVisible({ timeout: 30000 })
      expect(results).toHaveLength(6)
      const current = results.find(item => item.id === 'guard-0')!
      expect(current.ok).toBe(true)
      expect(JSON.parse(current.summary.slice(current.summary.indexOf('\n') + 1)).content).toBe('USER ' + rows[0])
      expect(results.find(item => item.id === 'guard-1')?.summary).toContain('changed since my edit')
      await expect(page.locator('.ant-modal-confirm').filter({ hasText: 'Undo' })).toHaveCount(0)
      const userText = 'USER ' + rows.join('\n').replace('TARGET500', 'EDITED500')
      await expect.poll(() => readSavedFile(page, file)).toBe(userText)
      await page.reload()
      await expect.poll(() => readSavedFile(page, file), { timeout: 30000 }).toBe(userText)
      save()
      await page.screenshot({ path: info.outputPath('later-user-edit-preserved.png') })
      return
    }
    const undoApproval = page.locator('.ant-modal-confirm').filter({ hasText: 'Undo' })
    await expect(undoApproval).toBeVisible({ timeout: 30000 })
    expect(await readSavedFile(page, file)).toBe(original.replace('TARGET500', 'EDITED500'))
    const afterRead = results.find(item => item.id === 'edit-1')!
    expect(JSON.parse(afterRead.summary.slice(afterRead.summary.indexOf('\n') + 1)).content).toBe(expectedSnippet.replace('TARGET500', 'EDITED500'))
    await undoApproval.locator('.ant-btn-primary').click()
    await expect(page.getByText('QA232-edit-DONE').first()).toBeVisible({ timeout: 30000 })
    expect(results).toHaveLength(5)
    expect(results.every(item => item.ok)).toBe(true)
    await expect.poll(() => readSavedFile(page, file)).toBe(original)
    if (label === 'mixed') {
      await page.reload()
      await expect.poll(() => readSavedFile(page, file), { timeout: 30000 }).toBe(original)
    }
    save()
    await page.screenshot({ path: info.outputPath('search-read-edit-undo.png') })
  })
}
