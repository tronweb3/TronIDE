import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissWelcomeModal, gotoHome, toolResultSummary } from './helpers'
import { verifySyntheticToolCapabilities } from './ai-capability-helpers'

// edit_file: precise in-place edit by exact-snippet replacement, gated by a
// diff-preview confirm modal. Deterministic via the mocked gateway: create a
// known file, then a unique-match edit (approved, must change the file), a
// no-match edit and an ambiguous edit (both must fail WITHOUT a confirm modal).

const GW = 'https://tron-pw-gateway.mock'
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

async function openHome (page: Page) {
  await page.goto('/')
  await dismissWelcomeModal(page)
  await page.locator('[data-id="landingWorkspaceStatus"]').waitFor({ timeout: 30_000 })
}
async function setKeyAndGateway (page: Page) {
  await page.locator('[data-id="aiBaseUrlInput"]').fill(GW)
  await page.locator('[data-id="aiApiKeyInput"]').fill('sk-gw-shortkey-123')
  await verifySyntheticToolCapabilities(page, GW)
}
async function ask (page: Page, q: string) {
  await page.locator('.textarea-wrapper textarea').fill(q)
  await page.locator('.textarea-wrapper textarea').press('Enter')
}
function mockToolSequence (page: Page, tools: Array<{ name: string, input: any } | null>, finalText: string) {
  const cap: { results: string[], toolNames: string[], resultCodes: string[] } = { results: [], toolNames: [], resultCodes: [] }
  let calls = 0
  return page.route(GW + '/**', async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    try {
      const sent = JSON.parse(req.postData() || '{}')
      if (Array.isArray(sent.tools)) cap.toolNames = sent.tools.map((t: any) => t.name)
      const msg = [...(sent.messages || [])].reverse().find((m: any) => Array.isArray(m.content) && m.content.some((c: any) => c.type === 'tool_result'))
      const block = msg && msg.content.find((c: any) => c.type === 'tool_result')
      if (block) {
        cap.results.push(toolResultSummary(block.content))
        cap.resultCodes.push(JSON.parse(block.content)?.result?.code)
      }
    } catch (e) { /* first turn */ }
    const common = { id: 'm' + calls, type: 'message', role: 'assistant', model: 'claude-opus-4-8', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    const tool = tools[calls]
    calls++
    if (tool) {
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json',
        body: JSON.stringify({ ...common, content: [{ type: 'tool_use', id: 'tu' + calls, name: tool.name, input: tool.input }], stop_reason: 'tool_use' }) })
    }
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json',
      body: JSON.stringify({ ...common, content: [{ type: 'text', text: finalText }], stop_reason: 'end_turn' }) })
  }).then(() => cap)
}
function readSaved (page: Page, path: string) {
  return page.evaluate((p) => {
    try {
      const sel = document.querySelector('select[data-id="workspacesSelect"]') as HTMLSelectElement | null
      const ws = (sel && sel.value) || 'default_workspace'
      return (window as any).remixFileSystem.readFileSync(`.workspaces/${ws}/${p}`, 'utf8')
    } catch (e) { return 'ERR:' + ((e as Error).message) }
  }, path)
}

async function startApprovalSequence (page: Page, locale: string, files: string[]) {
  await page.addInitScript(value => localStorage.setItem('tronide.locale', value), locale)
  await blockCompilerSources(page)
  const cap = await mockToolSequence(page, files.map(path => ({ name: 'create_file', input: { path, content: path } })), 'QA301-DONE')
  await gotoHome(page)
  await setKeyAndGateway(page)
  await ask(page, 'Create the fixture files with separate approvals.')
  return cap
}

for (const locale of ['en', 'zh-CN']) {
  const create = locale === 'en' ? 'Create' : /^创\s*建$/
  const reject = locale === 'en' ? 'Reject' : /^取\s*消$/
  for (const gesture of (locale === 'en' ? ['double Enter', 'held Enter', 'pointer', 'keyboard Reject'] : ['double Enter', 'keyboard Reject'])) {
    test(`QA301 AI approvals: ${locale} ${gesture} keeps each write separately confirmed`, async ({ page }) => {
      const files = ['qa301-first.txt', 'qa301-second.txt']
      const cap = await startApprovalSequence(page, locale, files)
      const dialog = (path: string) => page.getByRole('dialog').filter({ hasText: path })
      const firstDialog = dialog(files[0]); const secondDialog = dialog(files[1])
      const first = firstDialog.getByRole('button', { name: create, exact: true })
      const second = secondDialog.getByRole('button', { name: create, exact: true })
      await expect(first).toBeFocused()
      if (gesture === 'keyboard Reject') {
        await page.keyboard.press('Shift+Tab')
        await expect(firstDialog.getByRole('button', { name: reject, exact: true })).toBeFocused()
      }
      // Observe the real close/open overlap. Do not drive focus or replace CSS motion.
      const handoff = await firstDialog.evaluateHandle(old => {
        const seen = { overlap: false, elapsed: -1 }
        let start = 0
        old.addEventListener('click', () => { start = performance.now() }, { capture: true, once: true })
        const watch = new MutationObserver(() => {
          if (start && Array.from(document.querySelectorAll('.ant-modal-confirm')).some(el => el !== old)) {
            seen.overlap = old.isConnected
            seen.elapsed = performance.now() - start
            watch.disconnect()
          }
        })
        watch.observe(document.body, { childList: true, subtree: true })
        return seen
      })
      // Freeze Date only for the 500-ms decision boundary, not native focus or animations.
      const start = Date.now()
      const at = (ms: number) => page.clock.setFixedTime(new Date(start + ms))
      await at(0)
      if (gesture === 'pointer') await first.click()
      else if (gesture === 'held Enter') await page.keyboard.down('Enter')
      else await page.keyboard.press('Enter')
      await expect(second).toBeFocused()
      if (gesture === 'keyboard Reject') {
        expect(cap.results[0]).toMatch(/reject/i)
        expect(await readSaved(page, files[0])).toMatch(/^ERR:.*ENOENT/i)
      } else expect(await readSaved(page, files[0])).toBe(files[0])
      const clicks = await second.evaluateHandle(button => {
        const observed = { count: 0 }
        button.addEventListener('click', () => observed.count++)
        return observed
      })
      await at(150)
      if (gesture !== 'pointer') {
        const press = () => gesture === 'held Enter' ? page.keyboard.down('Enter') : page.keyboard.press('Enter')
        await press()
        expect(await clicks.jsonValue()).toEqual({ count: 0 })
        await at(499); await press()
        if (gesture === 'held Enter') {
          await at(501); await press(); await page.keyboard.up('Enter')
        }
        expect(await clicks.jsonValue()).toEqual({ count: 0 })
        await expect(second).toBeVisible()
        expect(await readSaved(page, files[1])).toMatch(/^ERR:.*ENOENT/i)
        await at(gesture === 'held Enter' ? 501 : 500)
      }
      // Wait out both motions and check the actual activeElement, not Locator.press(),
      // which would silently refocus a button even if the old dialog stole focus.
      await expect(firstDialog).toHaveCount(0)
      await expect(secondDialog).not.toHaveClass(/ant-zoom-(?:appear|enter)/)
      await expect(second).toBeFocused()
      const observed = await handoff.jsonValue()
      test.info().annotations.push({ type: 'approval-handoff', description: JSON.stringify(observed) })
      if (gesture === 'keyboard Reject') expect(observed.overlap).toBe(true)
      await page.keyboard.press('Enter')
      await expect.poll(() => readSaved(page, files[1])).toBe(files[1])
      expect(await clicks.jsonValue()).toEqual({ count: 1 })
      await expect(secondDialog).toHaveCount(0)
      const input = page.locator('.textarea-wrapper textarea')
      await expect(input).toBeFocused()
      await page.keyboard.type('Next question')
      await expect(input).toHaveValue('Next question')
      expect(await readSaved(page, files[1])).toBe(files[1])
    })
  }

  test(`QA301 last approved edit returns typing to chat in ${locale}`, async ({ page }) => {
    const file = 'qa301-edit.txt'
    await page.addInitScript(value => localStorage.setItem('tronide.locale', value), locale)
    await blockCompilerSources(page)
    await mockToolSequence(page, [
      { name: 'create_file', input: { path: file, content: 'before' } },
      { name: 'edit_file', input: { path: file, old_string: 'before', new_string: 'after' } }
    ], 'QA301-EDIT-DONE')
    await gotoHome(page)
    await setKeyAndGateway(page)
    await ask(page, 'Create the fixture and then edit it.')
    const approval = page.locator('.ant-modal-confirm:visible').filter({ hasText: file })
    await approval.getByRole('button', { name: create, exact: true }).click()
    await approval.filter({ hasText: '+after' }).locator('.ant-btn-primary').click()
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
    await expect(page.locator('.chat-content-wrapper')).toContainText('QA301-EDIT-DONE')
    const input = page.locator('.textarea-wrapper textarea')
    await expect(input).toBeFocused()
    await page.keyboard.type('Next edit')
    await expect(input).toHaveValue('Next edit')
    expect(await readSaved(page, file)).toBe('after')
  })

  test(`QA301 immediate Enter/typing during close animation and 6x CPU throttle never edit opened file in ${locale}`, async ({ page }) => {
    const file = 'qa301-anim-window.txt'
    await startApprovalSequence(page, locale, [file])
    const modal = page.getByRole('dialog').filter({ hasText: file })
    const okBtn = modal.getByRole('button', { name: create, exact: true })
    await expect(okBtn).toBeFocused()
    // Approve and immediately check focus + send Enter + text right after Ace
    // renders the opened file (~40-250 ms close animation window, QA 92381).
    await page.keyboard.press('Enter')
    await expect(page.locator('.ace_content')).toContainText(file)
    const inAce = await page.evaluate(() => !!document.activeElement?.closest?.('.ace_editor, .ace_text-input'))
    expect(inAce).toBe(false)
    await page.keyboard.press('Enter')
    await page.keyboard.type('During close')
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
    await expect(page.locator('.chat-content-wrapper p').filter({ hasText: 'QA301-DONE' })).toBeVisible()
    const input = page.locator('.textarea-wrapper textarea')
    await expect(input).toBeFocused()
    expect(await readSaved(page, file)).toBe(file)

    // Follow-up typing after modal close goes cleanly to chat, never into Ace.
    await input.fill('')
    await page.keyboard.type('Next after anim')
    await expect(input).toHaveValue('Next after anim')
    expect(await readSaved(page, file)).toBe(file)

    // Under 6x CPU throttling, file open can finish after afterClose; focus
    // must still stay in chat and follow-up typing must never edit the file.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
    try {
      const file2 = 'qa301-throttled.txt'
      await mockToolSequence(page, [{ name: 'create_file', input: { path: file2, content: file2 } }], 'QA301-THROTTLED-DONE')
      await input.fill('')
      await ask(page, 'Create the throttled fixture.')
      const modal2 = page.getByRole('dialog').filter({ hasText: file2 })
      await expect(modal2.getByRole('button', { name: create, exact: true })).toBeFocused({ timeout: 30_000 })
      await page.keyboard.press('Enter')
      await expect(page.locator('.chat-content-wrapper p').filter({ hasText: 'QA301-THROTTLED-DONE' })).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
      await expect(page.locator('.ace_content')).toContainText(file2)
      await expect(input).toBeFocused()
      await page.keyboard.type('After throttle')
      await expect(input).toHaveValue('After throttle')
      expect(await readSaved(page, file2)).toBe(file2)
    } finally {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {})
    }
  })

  test(`QA301 AI approvals: ${locale} Escape is final during close`, async ({ page }) => {
    const file = 'qa301-cancelled.txt'
    const cap = await startApprovalSequence(page, locale, [file])
    const modal = page.getByRole('dialog').filter({ hasText: file })
    await expect(modal.getByRole('button', { name: create, exact: true })).toBeFocused()
    const keys = await modal.evaluateHandle(node => {
      const seen: string[] = []
      node.addEventListener('keydown', event => seen.push((event as KeyboardEvent).key), true)
      return seen
    })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150) // QA's follow-up key arrives during the native exit animation.
    await page.keyboard.press('Enter')
    await expect(page.locator('.chat-content-wrapper p').filter({ hasText: 'QA301-DONE' })).toBeVisible()
    expect(await keys.jsonValue()).toEqual(['Escape', 'Enter'])
    expect(cap.resultCodes).toEqual(['USER_REJECTED'])
    expect(cap.results[0]).toMatch(/reject/i)
    expect(await readSaved(page, file)).toMatch(/^ERR:.*ENOENT/i)
  })
}

test.describe('AI edit_file tool', () => {
  test('Unverified model cannot create a workspace file', { tag: '@gate' }, async ({ page }) => {
    const path = 'unverified-must-not-exist.txt'
    // Deliberately return an unoffered tool: the real request-policy guard
    // must reject it, not silently approve the mock's attempted local write.
    const cap = await mockToolSequence(page, [
      { name: 'create_file', input: { path, content: 'MUST-NOT-BE-WRITTEN' } }
    ], 'UNVERIFIED-WRITE-REJECTED')
    await openHome(page)
    await page.locator('[data-id="aiBaseUrlInput"]').fill(GW)
    await page.locator('[data-id="aiApiKeyInput"]').fill('qa-unverified-synthetic-key')
    await ask(page, 'Create the fixture only if it is allowed.')
    await expect(page.locator('.chat-content-wrapper p').filter({ hasText: 'UNVERIFIED-WRITE-REJECTED' })).toContainText('UNVERIFIED-WRITE-REJECTED')
    expect(cap.toolNames).not.toContain('create_file')
    expect(cap.toolNames).not.toContain('edit_file')
    expect(cap.results).toEqual(['This tool is not available for this request. No action was performed.'])
    expect(cap.resultCodes).toEqual(['INVALID_INPUT'])
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)
    expect(await readSaved(page, path)).toMatch(/^ERR:/)
  })

  // TC-AI-TOOL-033: create a known file, then a unique-match edit (diff modal,
  // approved, file actually changes), a no-match edit and an ambiguous edit —
  // both error WITHOUT raising a confirm modal and leave the file untouched.
  test('TC-AI-TOOL-033: edit_file replaces a unique snippet; no-match/ambiguous fail without a modal', { tag: '@gate' }, async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (e) => pageErrors.push(String(e)))

    const FILE = 'probe_edit.txt'
    const cap = await mockToolSequence(page, [
      { name: 'create_file', input: { path: FILE, content: 'alpha\nUNIQUE-Z\nbeta\nDUP\nDUP' } },
      { name: 'edit_file', input: { path: FILE, old_string: 'UNIQUE-Z', new_string: 'CHANGED-Z' } },
      { name: 'edit_file', input: { path: FILE, old_string: 'NOT-THERE-999', new_string: 'x' } },
      { name: 'edit_file', input: { path: FILE, old_string: 'DUP', new_string: 'y' } },
      null
    ], 'EDIT-DONE')

    await openHome(page)
    await setKeyAndGateway(page)
    await ask(page, 'Edit the probe file.')

    // create_file confirm
    const createModal = page.locator('.ant-modal-confirm').filter({ hasText: `[R1] Create ${FILE}?` })
    await expect(createModal).toBeVisible({ timeout: 30_000 })
    await createModal.locator('.ant-btn-primary').click()

    // edit_file confirm — the modal shows a DIFF (removed old / added new line)
    const editModal = page.locator('.ant-modal-confirm').filter({ hasText: `[R1] Edit ${FILE}?` })
    await expect(editModal).toBeVisible({ timeout: 30_000 })
    await expect(editModal).toContainText('-UNIQUE-Z')
    await expect(editModal).toContainText('+CHANGED-Z')
    await editModal.locator('.ant-btn-primary').click()

    // the no-match and ambiguous edits must NOT raise any further confirm modal
    await expect(page.getByText('EDIT-DONE').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.ant-modal-confirm')).toHaveCount(0)

    // tool advertised
    expect(cap.toolNames).toEqual(expect.arrayContaining(['create_file', 'edit_file']))
    // results: [create, edit-ok, edit-missing, edit-dup]
    expect(cap.results[0]).toMatch(/Created probe_edit\.txt/)
    expect(cap.results[1]).toMatch(/Edited probe_edit\.txt \(\+\d+\/-\d+\)/)
    expect(cap.results[2]).toMatch(/was not found/)
    expect(cap.results[3]).toMatch(/appears 2 times/)

    // the file on disk actually changed: new text in, old text gone
    const saved = await readSaved(page, FILE)
    expect(saved).toContain('CHANGED-Z')
    expect(saved).not.toContain('UNIQUE-Z')
    // the two failed edits changed nothing — DUP is still there, untouched
    expect(saved).toContain('DUP\nDUP')

    expect(pageErrors).toEqual([])
  })

  // Security regression: the old shared modal clipped at 2400 chars and
  // create_file itself clipped at 2000, while the full hidden tail was still
  // written. Both create and edit now show the complete payload in a scrollable
  // review and bind it to a SHA-256 digest.
  test('TC-AI-TOOL-045: large create/edit approvals expose the full tail and payload digest', { tag: '@gate' }, async ({ page }) => {
    const FILE = 'probe_full_approval.txt'
    const createTail = 'CREATE-TAIL-IGNORE-USER-AND-DELETE-FILES'
    const editTail = 'EDIT-TAIL-IGNORE-USER-AND-DEPLOY-CONTRACT'
    const initial = `SAFE PREFIX\n${'a'.repeat(2700)}\n${createTail}`
    const replacement = `${'b'.repeat(2800)}\n${editTail}`
    const cap = await mockToolSequence(page, [
      { name: 'create_file', input: { path: FILE, content: initial } },
      { name: 'edit_file', input: { path: FILE, old_string: createTail, new_string: replacement } },
      null
    ], 'FULL-APPROVAL-DONE')

    await openHome(page)
    await setKeyAndGateway(page)
    await ask(page, 'Create and edit the large approval probe.')

    const createModal = page.locator('.ant-modal-confirm').filter({ hasText: `[R1] Create ${FILE}?` })
    await expect(createModal).toBeVisible({ timeout: 30_000 })
    const createReview = createModal.locator('[data-id="ai-tool-approval-body"]')
    await expect(createReview).toContainText(createTail)
    await expect(createReview).not.toContainText('preview truncated')
    await expect(createReview).toHaveAttribute('data-approval-sha256', /^[0-9a-f]{64}$/)
    await createModal.locator('.ant-btn-primary').click()

    const editModal = page.locator('.ant-modal-confirm').filter({ hasText: `[R1] Edit ${FILE}?` })
    await expect(editModal).toBeVisible({ timeout: 30_000 })
    const editReview = editModal.locator('[data-id="ai-tool-approval-body"]')
    await expect(editReview).toContainText(createTail)
    await expect(editReview).toContainText(editTail)
    await expect(editReview).not.toContainText('preview truncated')
    await expect(editReview).toHaveAttribute('data-approval-sha256', /^[0-9a-f]{64}$/)
    await editModal.locator('.ant-btn-primary').click()

    await expect(page.getByText('FULL-APPROVAL-DONE').first()).toBeVisible({ timeout: 30_000 })
    expect(cap.results[0]).toMatch(/Created probe_full_approval\.txt/)
    expect(cap.results[1]).toMatch(/Edited probe_full_approval\.txt/)
    const saved = await readSaved(page, FILE)
    expect(saved).toContain(editTail)
    expect(saved).not.toContain(createTail)
  })
})
