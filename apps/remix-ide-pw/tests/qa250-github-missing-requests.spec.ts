import { expect, Page, Route, test } from '@playwright/test'
import { blockCompilerSources, createFile, gotoHome, readSavedFile, saveCurrentFile, seedGithubBffSession, setEditorText } from './helpers'

// Only HTTP/auth are synthetic. Real Home callbacks and workspace persistence.
const reply = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,PUT,OPTIONS' }, body: JSON.stringify(body) })
async function ready (page: Page) {
  await blockCompilerSources(page)
  await page.addInitScript(() => localStorage.setItem('usageIntroductionModalOpened', 'true'))
  await gotoHome(page)
  await seedGithubBffSession(page)
  const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
  if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
}
async function submit (page: Page, file: string, commit: boolean) {
  await page.locator('.homeIcon[role="button"]').click()
  await page.locator(`[data-id="${commit ? 'landingGithubTokenCommit' : 'landingGithubTokenImport'}"]`).click()
  await page.locator('#prompt_text').fill('https://github.com/fixture/repo/blob/main/' + file)
  await page.locator('#modal-footer-ok').click()
}
for (const [commit, depth] of [[false, 1], [false, 4], [false, 5], [false, 6], [true, 1], [true, 5]] as const) {
  test(`QA250 #95 ${commit ? 'new-file commit' : 'missing import'} makes no duplicate file GET at depth${depth}`, async ({ page }) => {
    const file = [...Array(depth - 1).fill('dir'), 'new.txt'].join('/')
    const calls: { path: string, ref: string | null, method: string, body: any }[] = []
    await page.route('**/api/repos/**', route => {
      const request = route.request(); const url = new URL(request.url())
      if (request.method() === 'OPTIONS') return reply(route, 204, {})
      calls.push({ path: url.pathname, ref: url.searchParams.get('ref'), method: request.method(), body: request.postDataJSON() })
      if (request.method() === 'PUT') return reply(route, 201, { commit: { sha: 'synthetic-commit' } })
      if (url.pathname.endsWith('/contents') && (!url.search || url.searchParams.get('ref') === 'refs/heads/main')) return reply(route, 200, [])
      return reply(route, 404, { message: 'Not Found' })
    })
    await ready(page)
    if (commit) {
      await createFile(page, 'local.txt')
      await setEditorText(page, 'QA95 中文 draft\n')
      await saveCurrentFile(page, 'local.txt', 'QA95 中文 draft')
    }
    await submit(page, file, commit)
    if (commit) {
      await expect.poll(() => calls.filter(c => c.method === 'PUT').length).toBe(1)
      const put = calls.find(c => c.method === 'PUT')!
      expect(put.path).toBe('/tronide-github-bff/api/repos/fixture/repo/contents/' + file)
      expect(put.body.branch).toBe('main'); expect(put.body.sha).toBeNull()
      expect(Buffer.from(put.body.content, 'base64').toString()).toBe('QA95 中文 draft\n')
      expect(await readSavedFile(page, 'local.txt')).toBe('QA95 中文 draft\n')
    } else {
      await expect(page.getByText('GitHub file or branch not found. Check the file URL and branch, then try again.', { exact: true })).toBeVisible()
      expect(await page.evaluate(file => {
        const ws = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
        return (window as any).remixFileSystem.existsSync(`.workspaces/${ws}/github/fixture/repo/${file}`)
      }, file)).toBe(false)
    }
    const reads = calls.filter(c => c.method === 'GET')
    expect(reads.filter(c => c.path.endsWith('/contents/' + file))).toHaveLength(1)
    expect(reads).toHaveLength(3)
    expect(reads.map(c => c.ref)).toEqual(['refs/heads/main', null, 'refs/heads/main'])
    expect(calls.filter(c => c.method === 'PUT')).toHaveLength(commit ? 1 : 0)
  })
}
