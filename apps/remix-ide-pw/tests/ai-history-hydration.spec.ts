import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

async function configure (page: Page) {
  await page.locator('[data-id="aiWorkspaceActionsToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiStreamingToggle"]').setChecked(false, { force: true })
  await page.locator('[data-id="aiBaseUrlInput"]').fill('https://qa-history.invalid')
  await page.locator('[data-id="aiApiKeyInput"]').fill('synthetic-not-a-credential')
}
async function reveal (page: Page) {
  const header = page.locator('.ai-topset-wrapper .ant-collapse-header')
  if (await header.getAttribute('aria-expanded') === 'true') await header.click()
  const earlier = page.locator('[data-id="aiToggleEarlierConversations"]')
  if (await earlier.isVisible()) await earlier.click()
}
async function send (page: Page, value: string) {
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill(value); await input.press('Enter')
}
async function saved (page: Page, value: string) {
  await expect.poll(() => page.evaluate(text => (window as any).lastHistoryWrite?.includes(text), value)).toBe(true)
}

test.beforeEach(async ({ page }) => {
  await blockCompilerSources(page)
  await page.addInitScript(() => {
    localStorage.setItem('usageIntroductionModalOpened', 'true')
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      const req = put.call(this, value, key)
      if (key === 'chatList') req.addEventListener('success', () => { (window as any).lastHistoryWrite = JSON.stringify(value) })
      return req
    }
  })
  await page.route('https://qa-history.invalid/**', route => route.fulfill({
    status: 200,
    headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
    contentType: 'application/json',
    body: JSON.stringify({ id: 'qa', type: 'message', role: 'assistant', content: [{ type: 'text', text: route.request().postData()?.includes('NEW-PROMPT') ? 'NEW-ANSWER' : 'OLD-ANSWER' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
  }))
  await gotoHome(page); await configure(page); await send(page, 'OLD-PROMPT')
  await expect(page.getByText('OLD-ANSWER', { exact: true })).toBeVisible(); await saved(page, 'OLD-ANSWER')
})

test('late history cannot overwrite the draft or a newly sent answer', async ({ page }, info) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('qa-held-history')) return
    sessionStorage.setItem('qa-held-history', 'true')
    const get = IDBObjectStore.prototype.get
    IDBObjectStore.prototype.get = function (key) {
      const req = get.call(this, key)
      if (key === 'chatList') {
        const original = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!
        let handler: ((event: Event) => void) | null = null
        Object.defineProperty(req, 'onsuccess', {
          get () { return handler },
          set (fn) {
            handler = fn
            original.set!.call(req, function (event) {
              (window as any).releaseHistory = () => fn.call(req, event)
            })
          }
        })
      }
      return req
    }
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseHistory)).toBe('function')
  await configure(page)
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('NEW-PROMPT'); await input.press('Enter')
  await expect(page.locator('[data-id="aiSendButton"]')).toBeDisabled()
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toContainText('Loading chat history')
  await expect(page.getByText('NEW-ANSWER', { exact: true })).toHaveCount(0)
  await page.evaluate(() => (window as any).releaseHistory())
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  await expect(input).toHaveValue('NEW-PROMPT'); await input.press('Enter')
  await expect(page.getByText('NEW-ANSWER', { exact: true })).toBeVisible(); await saved(page, 'NEW-ANSWER')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-id="aiChatLoadStatus"]')).toBeHidden()
  await expect(input).toBeVisible(); await reveal(page)
  await expect(page.getByText('OLD-ANSWER', { exact: true })).toBeVisible()
  await expect(page.getByText('NEW-ANSWER', { exact: true })).toBeVisible()
  await page.locator('.chat-content-wrapper').screenshot({ animations: 'disabled', path: info.outputPath('both-conversations-retained.png') })
})

test('failed history read is explicit and Retry restores saved records before sending', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(String(error)))
  await page.addInitScript(() => {
    if (sessionStorage.getItem('qa-failed-history')) return
    sessionStorage.setItem('qa-failed-history', 'true')
    const get = IDBObjectStore.prototype.get
    ;(window as any).restoreHistoryRead = () => { IDBObjectStore.prototype.get = get }
    IDBObjectStore.prototype.get = function (key) {
      if (key === 'chatList') throw new DOMException('Synthetic history read failure', 'UnknownError')
      return get.call(this, key)
    }
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  const status = page.locator('[data-id="aiChatLoadStatus"]')
  await expect(status).toContainText('Chat history could not be loaded')
  await configure(page)
  const input = page.locator('.textarea-wrapper textarea')
  await input.fill('NEW-PROMPT'); await input.press('Enter')
  await expect(page.locator('[data-id="aiSendButton"]')).toBeDisabled()
  await expect(page.getByText('NEW-ANSWER', { exact: true })).toHaveCount(0)
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator('[data-id="landingAiTaskCodeTest"]').click()
  await expect(page.locator('[data-id="aiRequestNotice"]')).toContainText('Chat history could not be loaded')
  await status.screenshot({ animations: 'disabled', path: info.outputPath('history-read-retry.png') })
  await page.evaluate(() => (window as any).restoreHistoryRead())
  await status.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(status).toBeHidden(); await expect(input).toHaveValue('NEW-PROMPT')
  await expect(page.locator('[data-id="aiRequestNotice"]')).toBeHidden()
  await input.press('Enter'); await expect(page.getByText('NEW-ANSWER', { exact: true })).toBeVisible(); await saved(page, 'NEW-ANSWER')
  await page.reload({ waitUntil: 'domcontentloaded' }); await expect(input).toBeVisible()
  await expect(status).toBeHidden(); await reveal(page)
  await expect(page.getByText('OLD-ANSWER', { exact: true })).toBeVisible()
  await expect(page.getByText('NEW-ANSWER', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})
