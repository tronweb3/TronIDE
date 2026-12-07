import { expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, createFile, gotoHome, readSavedFile, saveCurrentFile, seedGithubBffSession, setEditorText } from './helpers'
const reply = (route: Route, status: number, body: unknown, raw = false) => route.fulfill({ status, contentType: raw ? 'text/plain' : 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,OPTIONS' }, body: raw ? String(body) : JSON.stringify(body) })
const filePayload = (text: string, raw = false) => ({ type: 'file', encoding: raw ? 'none' : 'base64', size: Buffer.byteLength(text), content: raw ? '' : Buffer.from(text).toString('base64'), sha: 'branch-sha' })
async function ready (page: Page) {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await seedGithubBffSession(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
}
async function submit (page: Page, target: string, commit = false) {
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator(`[data-id="${commit ? 'landingGithubTokenCommit' : 'landingGithubTokenImport'}"]`).click()
  await page.locator('#prompt_text').fill(target)
  await page.locator('#modal-footer-ok').click()
}
// All BFF responses are synthetic; real production Home handlers and file bytes.
for (const mode of ['inline', 'raw', 'new-file'] as const) {
  test('QA250 #96 short tag cannot redirect slash-branch ' + mode + ' import or commit', async ({ page }) => {
    const calls: { method: string, path: string, ref: string | null, body: any, raw: boolean }[] = []
    const text = 'branch-only 中文\n'
    await page.route('**/api/repos/**', route => {
      const request = route.request(); const url = new URL(request.url()); const ref = url.searchParams.get('ref')
      const raw = /github.raw/.test(request.headers().accept || '')
      if (request.method() === 'OPTIONS') return reply(route, 204, {})
      calls.push({ method: request.method(), path: url.pathname, ref, body: request.postDataJSON(), raw })
      if (request.method() === 'PUT') return reply(route, 201, { commit: { sha: 'synthetic-write' } })
      if (url.pathname.endsWith('/contents')) return reply(route, !ref || ref === 'refs/heads/release/v1' || ref === 'refs/tags/release' ? 200 : 404, [])
      if (ref === 'release' || ref === 'refs/tags/release') return reply(route, 200, filePayload('WRONG SHORT TAG'))
      if (['release/v1', 'refs/heads/release/v1'].includes(ref || '')) {
        // A same-name tag also exists; only the explicit head reads branch bytes.
        if (ref === 'release/v1') return reply(route, 200, filePayload('WRONG SAME-NAME TAG'))
        if (mode === 'new-file') return reply(route, 404, { message: 'Not Found' })
        return reply(route, 200, raw ? text : filePayload(text, mode === 'raw'), raw)
      }
      return reply(route, 404, { message: 'Not Found' })
    })
    await ready(page)
    const target = 'https://github.com/fixture/repo/blob/release/v1/note.txt'
    if (mode === 'new-file') {
      await createFile(page, 'local.txt'); await setEditorText(page, text); await saveCurrentFile(page, 'local.txt', 'branch-only')
    } else {
      await submit(page, target)
      await expect.poll(async () => ({ selected: await readSavedFile(page, 'github/fixture/repo/note.txt'), wrong: await readSavedFile(page, 'github/fixture/repo/v1/note.txt') })).toEqual({ selected: text, wrong: '' })
      if (mode === 'raw') expect(calls.find(c => c.raw)?.ref).toBe('refs/heads/release/v1')
    }
    await submit(page, target, true)
    await expect.poll(() => calls.filter(c => c.method === 'PUT').length).toBe(1)
    const put = calls.find(c => c.method === 'PUT')!
    expect(put.path).toMatch(/\/contents\/note.txt$/)
    expect(put.body.branch).toBe('release/v1'); expect(put.body.sha).toBe(mode === 'new-file' ? null : 'branch-sha')
    expect(Buffer.from(put.body.content, 'base64').toString()).toBe(text)
    expect(calls.filter(c => c.method === 'GET').every(c => c.ref === null || c.ref.startsWith('refs/heads/'))).toBe(true)
  })
}
test('QA250 #96 a slash tag remains importable when no matching branch exists', async ({ page }) => {
  const text = 'tag-only 中文\n'; const refs: (string | null)[] = []
  await page.route('**/api/repos/**', route => {
    const request = route.request(); const url = new URL(request.url()); const ref = url.searchParams.get('ref')
    if (request.method() === 'OPTIONS') return reply(route, 204, {})
    expect(request.method()).toBe('GET'); refs.push(ref)
    if (url.pathname.endsWith('/contents')) return reply(route, !ref || ref === 'refs/tags/v2/release' ? 200 : 404, [])
    return reply(route, ref === 'refs/tags/v2/release' ? 200 : 404, ref === 'refs/tags/v2/release' ? filePayload(text) : { message: 'Not Found' })
  })
  await ready(page)
  await submit(page, 'https://github.com/fixture/repo/blob/v2/release/note.txt')
  await expect.poll(() => readSavedFile(page, 'github/fixture/repo/note.txt')).toBe(text)
  expect(refs.at(-1)).toBe('refs/tags/v2/release')
})
