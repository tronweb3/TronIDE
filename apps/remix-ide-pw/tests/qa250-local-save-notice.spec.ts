/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { fork, ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { blockCompilerSources, gotoHome, getEditorText, setEditorText, ensureSidePanel } from './helpers'

test('QA250 #260 actual helper refusal gives private reactive feedback and clears only after a real save', async ({ page, context, baseURL }, info) => {
  test.setTimeout(90000)
  const origin = new URL(baseURL!).origin
  await context.grantPermissions(['local-network-access'], { origin })
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qa250-save-notice-')))
  fs.writeFileSync(path.join(folder, 'OWNED-QA210.txt'), 'Isolated QA210 reconnect fixture\n')
  const original = 'original local bytes\n'; const file = path.join(folder, 'README.md'); const pin = path.join(folder, 'Pinned.md')
  fs.writeFileSync(file, original); fs.linkSync(file, pin)
  const child: ChildProcess = fork(path.resolve('scripts/qa-remixd-owned-fixture.cjs'), [folder, origin, '0'], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  let stdout = ''; let stderr = ''; let closed = false
  child.stdout!.on('data', bytes => { stdout += bytes }); child.stderr!.on('data', bytes => { stderr += bytes })
  const done = new Promise(resolve => child.once('close', (code, signal) => { closed = true; resolve({ code, signal }) }))
  const requests: any[] = []; let timer
  page.on('websocket', socket => socket.on('framesent', frame => {
    try { const value = JSON.parse(String(frame.payload)); if (['request', 'call'].includes(value.action) && ['set', 'setIfUnchanged'].includes(value.key)) requests.push(value) } catch (_) {}
  }))
  try {
    const ready: any = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Owned real CLI did not listen')), 15000)
      child.once('message', (message: any) => { clearTimeout(timer); message.realCli && message.port ? resolve(message) : reject(new Error('Owned CLI refused startup')) }); child.once('error', reject)
    })
    await page.route('http://127.0.0.1:65520/**', async route => {
      const response = await route.fetch({ url: route.request().url().replace(':65520', ':' + ready.port) }); await route.fulfill({ response })
    })
    await page.addInitScript(port => {
      const Native = window.WebSocket
      window.WebSocket = class extends Native { constructor (url: string | URL, protocols?: string | string[]) { super(String(url).replace('ws://127.0.0.1:65520', 'ws://127.0.0.1:' + port), protocols) } }
    }, ready.port)
    await blockCompilerSources(page); await gotoHome(page)
    await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtonremixd"]')
    await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click(); await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
    await expect(page.locator('#workspacesSelect')).toHaveValue(' - connect to localhost - ', { timeout: 30000 })
    await ensureSidePanel(page, 'filePanel', '[data-path="README.md"]'); await page.locator('[data-path="README.md"]').click()
    await expect.poll(() => getEditorText(page)).toBe(original)
    const first = original + 'first unsaved draft 中文\n'; await setEditorText(page, first)
    const message = page.locator('.ant-notification-notice').filter({ hasText: 'Local file not saved: README.md' })
    await expect(message).toBeVisible(); expect(fs.readFileSync(file, 'utf8')).toBe(original); expect(fs.readFileSync(pin, 'utf8')).toBe(original)
    expect(await getEditorText(page)).toBe(first)
    const second = first + 'second unsaved draft\n'; await setEditorText(page, second)
    await expect.poll(() => requests.some(frame => frame.payload?.some((arg: any) => arg?.content === second))).toBe(true)
    await expect(page.locator('.ant-notification-notice')).toHaveCount(1)
    const translations = [
      ['en', 'Local file not saved: README.md', 'Local file was not saved. Your edits are still open.'],
      ['zh-CN', '本地文件未保存：README.md', '本地文件未保存，编辑内容仍保留在标签页中。'],
      ['zh-TW', '本機檔案未儲存：README.md', '本機檔案未儲存，編輯內容仍保留在分頁中。']
    ]
    for (const [locale, title, description] of translations) {
      await page.locator('[data-id="headerInterfaceLanguage"]').selectOption(locale)
      const notice = page.locator('.ant-notification-notice'); await expect(notice).toContainText(title); await expect(notice).toContainText(description); await expect(notice).not.toContainText(folder)
    }
    await page.locator('[data-id="headerInterfaceLanguage"]').selectOption('en')
    await page.getByRole('button', { name: 'Close README.md', exact: true }).click()
    const refusal = page.getByRole('dialog', { name: 'File kept open', exact: true })
    await expect(refusal).toBeVisible(); await expect(refusal).not.toContainText(folder)
    expect(await getEditorText(page)).toBe(second); expect(fs.readFileSync(file, 'utf8')).toBe(original)
    await refusal.locator('#modal-footer-ok').click()
    fs.unlinkSync(pin) // remove only this test's known hard-link refusal condition
    const saved = second + 'explicit retry after fixing the file\n'; await setEditorText(page, saved)
    await expect.poll(() => fs.readFileSync(file, 'utf8'), { timeout: 10000 }).toBe(saved)
    await expect(page.locator('.ant-notification-notice')).toHaveCount(0)
    await page.getByRole('button', { name: 'Close README.md', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Close README.md', exact: true })).toHaveCount(0)
    await page.locator('[data-path="README.md"]').click(); await expect.poll(() => getEditorText(page)).toBe(saved)
    child.kill('SIGTERM'); expect(await done).toEqual({ code: 0, signal: null }); expect(stdout).toContain('Stopping: draining accepted file saves')
    await info.attach('real-local-save-notice', { body: JSON.stringify({ folder, helper: ready, writes: requests.length, originalPreservedOnFailure: true, saved, cleanExit: true }), contentType: 'application/json' })
  } finally {
    clearTimeout(timer)
    if (!closed) { child.kill('SIGTERM'); const result = await Promise.race([done, new Promise(resolve => setTimeout(() => resolve('timeout'), 10000))]); if (result === 'timeout') { child.kill('SIGKILL'); await done } }
    if (stderr) await info.attach('owned-helper-stderr', { body: stderr, contentType: 'text/plain' })
  }
})
