/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, dismissWelcomeModal, gotoHome, getEditorText, ensureSidePanel } from './helpers'

const A = 'a'.repeat(32); const B = 'b'.repeat(32); const missing = 'c'.repeat(32); const offline = 'd'.repeat(32)
const modal = (page: Page) => page.locator('[data-id="modalDialogContainer"]:visible')
async function gistDialog (page: Page, id: string) {
  const path = 'gist-' + id + '/QA281.txt'
  const dialog = modal(page).filter({ has: page.locator('code', { hasText: path }) })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('code')).toHaveText(path)
  // The legacy dialog slides in from top:-300px. Bind the reviewed file and
  // await its actual animation state rather than clicking any visible modal
  // during the preceding cancellation or the next dialog's entrance.
  await expect.poll(() => dialog.evaluate(element => element.getAnimations({ subtree: true })
    .filter(animation => animation.pending || animation.playState === 'running').length)).toBe(0)
  return dialog
}
const navigate = (page: Page, params: Record<string, string>) => page.evaluate(params => { location.hash = Object.entries(params).map(([key, value]) => key + '=' + value).join('&') }, params)
const read = (page: Page, id: string) => page.evaluate(path => {
  try { return (window as any).remixFileSystem.readFileSync(path, 'utf8') } catch { return null }
}, '/.workspaces/gist-sample/gist-' + id + '/QA281.txt')
async function edit (page: Page, id: string) {
  // Isolated synthetic fixture bytes only, through the same durable backend as
  // the existing overwrite gate. Imports/decisions use public hash and UI.
  // Mirror bytes appear before the import's durable read-back completes. Do not
  // turn this post-import edit fixture into a concurrent-write rollback test.
  await expect.poll(() => page.evaluate(path => JSON.parse(localStorage.getItem('tronide.workspace-operation-journal.v1') || '[]')
    .find((entry: any) => entry.operationCode === 'gist-import' && entry.workspace === 'gist-sample' && entry.paths?.includes(path))?.state,
  'gist-' + id + '/QA281.txt')).toBe('completed')
  await page.evaluate(async path => {
    (window as any).remixFileSystem.writeFileSync(path, 'local edit')
    await (window as any).tronideWorkspaceStorage.whenIdle()
  }, '/.workspaces/gist-sample/gist-' + id + '/QA281.txt')
}
async function compilerChanges (page: Page) {
  for (const [key, value] of Object.entries({ optimize: 'true', runs: '201', evmVersion: 'tron', version: 'builtin' })) {
    await page.evaluate(({ key, value }) => {
      const parts = location.hash.slice(1).split('&').filter(part => part && part.split('=')[0] !== key)
      location.hash = [...parts, key + '=' + value].join('&')
    }, { key, value })
    // Hash tasks and promise continuations must have run before the negative
    // assertion; no network retry or product timer is changed.
    await page.waitForTimeout(150)
  }
}
for (const locale of ['en', 'zh-CN', 'zh-TW']) {
  test(`QA281 ${locale} cold failures and cancelled imports stay single-shot; explicit retry works @gate`, async ({ page }, info) => {
    test.setTimeout(120000)
    await blockCompilerSources(page)
    await page.addInitScript(locale => localStorage.setItem('tronide.locale', locale), locale)
    const requests: string[] = []
    await page.route('https://api.github.com/gists/**', async route => {
      const id = route.request().url().split('/').pop()!; requests.push(id)
      if (id === missing) return route.fulfill({ status: 404, json: { message: 'Not Found' } })
      if (id === offline) return route.abort('failed')
      return route.fulfill({ json: { files: { 'QA281.txt': { content: 'remote ' + id, truncated: false } } } })
    })
    await page.goto('/#gist=' + missing, { waitUntil: 'domcontentloaded' })
    const errorTitle = locale === 'en' ? 'Gist load error' : locale === 'zh-CN' ? 'Gist 加载失败' : 'Gist 載入失敗'
    await expect(modal(page)).toContainText(errorTitle, { timeout: 30000 })
    await modal(page).locator('#modal-footer-ok').click()
    await dismissWelcomeModal(page)
    await compilerChanges(page)
    expect(requests).toEqual([missing]); await expect(modal(page)).toHaveCount(0)
    await navigate(page, { gist: offline }); await expect(modal(page)).toContainText(errorTitle)
    await modal(page).locator('#modal-footer-ok').click(); await compilerChanges(page)
    expect(requests).toEqual([missing, offline]); await expect(modal(page)).toHaveCount(0)
    await page.reload({ waitUntil: 'domcontentloaded' }); await expect(modal(page)).toContainText(errorTitle)
    await modal(page).locator('#modal-footer-ok').click(); await compilerChanges(page)
    expect(requests).toEqual([missing, offline, offline]); await expect(modal(page)).toHaveCount(0)
    await navigate(page, { gist: A }); await expect.poll(() => read(page, A)).toBe('remote ' + A)
    await edit(page, A); await page.reload({ waitUntil: 'domcontentloaded' })
    await (await gistDialog(page, A)).locator('#modal-footer-cancel').click()
    await expect(modal(page)).toHaveCount(0)
    await compilerChanges(page); expect(await read(page, A)).toBe('local edit')
    expect(requests).toEqual([missing, offline, offline, A, A]); await expect(modal(page)).toHaveCount(0)
    await ensureSidePanel(page, 'solidity', '#runs')
    await page.locator('label[for="optimize"]').click()
    await page.locator('#runs').fill('202'); await page.locator('#runs').press('Tab')
    await expect(page.locator('#runs')).toHaveValue('202')
    await page.waitForTimeout(300); expect(requests).toEqual([missing, offline, offline, A, A]); await expect(modal(page)).toHaveCount(0)
    await navigate(page, { gist: B }); await expect.poll(() => read(page, B)).toBe('remote ' + B)
    await edit(page, B); await navigate(page, {}); await navigate(page, { gist: B })
    await (await gistDialog(page, B)).locator('#modal-footer-cancel').click()
    await expect(modal(page)).toHaveCount(0)
    await navigate(page, { gist: A }); const confirmation = await gistDialog(page, A)
    expect(await read(page, A)).toBe('local edit'); await confirmation.locator('#modal-footer-ok').click()
    await expect(confirmation).toHaveCount(0)
    await expect.poll(() => read(page, A)).toBe('remote ' + A)
    expect(requests).toEqual([missing, offline, offline, A, A, B, B, A])
    expect(await read(page, B)).toBe('local edit')
    await info.attach('command-evidence', { body: JSON.stringify({ locale, requests, savedA: await read(page, A), savedB: await read(page, B) }), contentType: 'application/json' })
  })
}

test('QA281 native fast URL commands keep order and old completion cannot consume new payload @gate', async ({ page }, info) => {
  await blockCompilerSources(page); await gotoHome(page)
  const requests: string[] = []; const releases: Map<string, () => void> = new Map()
  const urls = ['A', 'B', 'C'].map(id => 'https://raw.githubusercontent.com/qa281/fixture/main/' + id + '.sol')
  await page.route('https://raw.githubusercontent.com/qa281/fixture/main/**', async route => {
    const url = route.request().url(); requests.push(url)
    await new Promise<void>(resolve => releases.set(url, resolve))
    await route.fulfill({ contentType: 'text/plain', body: '// ' + url.split('/').pop() })
  })
  await navigate(page, { url: encodeURIComponent(urls[0]) }); await expect.poll(() => requests.length).toBe(1)
  // Both assignments occur before native hashchange delivery. Each event must
  // retain its own newURL, not read the latest address bar (C) twice.
  await page.evaluate(urls => { location.hash = 'url=' + encodeURIComponent(urls[1]); location.hash = 'url=' + encodeURIComponent(urls[2]) + '&runs=201' }, urls)
  releases.get(urls[0])!(); await expect.poll(() => requests.length).toBe(2)
  expect(requests[1]).toBe(urls[1]); expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('url')).toBe(urls[2])
  releases.get(urls[1])!(); await expect.poll(() => requests.length).toBe(3)
  expect(requests[2]).toBe(urls[2]); expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('url')).toBe(urls[2])
  releases.get(urls[2])!(); await expect.poll(() => getEditorText(page)).toBe('// C.sol')
  await expect.poll(() => page.url()).not.toContain('url='); expect(page.url()).toContain('runs=201')
  await info.attach('native-order', { body: JSON.stringify({ requests, finalUrl: page.url(), editor: await getEditorText(page) }), contentType: 'application/json' })
})

test('QA281 rejected code and URL are not retried by settings; valid code remaps remain usable @gate', async ({ page }) => {
  await blockCompilerSources(page); await gotoHome(page)
  for (const params of [{ code: '%%%' }, { url: encodeURIComponent('https://example.invalid/blocked.sol') }]) {
    await navigate(page, params); await expect(modal(page)).toBeVisible(); await modal(page).locator('#modal-footer-ok').click()
    await compilerChanges(page); await expect(modal(page)).toHaveCount(0)
  }
  const source = '// Unicode 日本語\ncontract QA281 {}'; const remaps = '@qa=./qa'
  await navigate(page, { code: encodeURIComponent(Buffer.from(source).toString('base64')), remaps: encodeURIComponent(Buffer.from(remaps).toString('base64')), runs: '201' })
  await expect.poll(() => getEditorText(page)).toBe(source)
  const saved = await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/code-sample/remappings.txt', 'utf8'))
  expect(saved).toBe(remaps); await expect.poll(() => page.url()).not.toContain('code='); expect(page.url()).toContain('runs=201')
})
