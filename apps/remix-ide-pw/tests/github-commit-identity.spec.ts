import { test, expect, Page, BrowserContext, Route } from '@playwright/test'
import { gotoHome, ensureFilePanel, readSavedFile, getEditorText } from './helpers'
import fs from 'node:fs/promises'

// Authentication is established by clicking the
// product's actual popup flow; no app API, session storage write or real BFF is used.
test.setTimeout(90_000)
test.use({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
const changedMessage = 'GitHub connection changed. This commit was not sent. Confirm the account and try again.'
const actors = {
  A: { session: 'qap1__' + 'a'.repeat(37), login: 'qa-p1-actor-a', userId: 91001 },
  B: { session: 'qap1__' + 'b'.repeat(37), login: 'qa-p1-actor-b', userId: 91002 }
}
const destination = 'https://github.com/fixture/repo/blob/main/identity-target.txt'
const apiPath = '/api/repos/fixture/repo/contents/identity-target.txt'
const sourcePath = 'identity-source.txt'
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,PUT,DELETE,OPTIONS'
}
type Mode = 'normal' | 'disconnect-only' | 'identity-change'
const observations = new Map<string, any>()
function actorFor (session: string | null | undefined) {
  return session === actors.A.session ? 'A' : session === actors.B.session ? 'B' : session ? 'UNKNOWN' : 'NONE'
}
function json (route: Route, status: number, body: unknown) {
  return route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) })
}
const header = (page: Page) => page.locator('[data-id="headerGithubConnect"]')
async function currentActor (page: Page) {
  return actorFor(await page.evaluate(() => sessionStorage.getItem('tronide.github.session')))
}
async function connect (page: Page, actor: 'A' | 'B') {
  const opening = page.waitForEvent('popup')
  await header(page).click()
  const popup = await opening
  await expect(popup.locator('#approve')).toBeVisible()
  await popup.locator('#approve').click()
  await expect(header(page)).toContainText(actors[actor].login)
  await expect.poll(() => currentActor(page)).toBe(actor)
}
async function disconnect (page: Page) {
  await header(page).click()
  await page.locator('[data-id="headerGithubDisconnect"]').click()
  await expect(header(page)).toHaveAccessibleName('Connect GitHub')
  await expect.poll(() => currentActor(page)).toBe('NONE')
}

async function prepare (page: Page, context: BrowserContext, baseURL: string, state: any) {
  const origin = new URL(baseURL).origin
  let releaseLookup = () => {}
  const lookupReady = new Promise<void>(resolve => { releaseLookup = resolve })
  let lookupReleased = false
  const release = () => {
    if (lookupReleased) return
    lookupReleased = true
    state.events.push({ event: 'release-existing-file-GET', at: Date.now() })
    releaseLookup()
  }
  await page.routeWebSocket('**/*', websocket => websocket.close())
  // All external services are blocked unless fulfilled by the synthetic routes
  // below. The actual static icon dependency is read-only and not a fake app API.
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    const staticIcon = url.origin === 'https://use.fontawesome.com' && url.pathname.startsWith('/releases/v5.8.1/')
    if (['GET', 'HEAD'].includes(request.method()) && (url.origin === origin || staticIcon)) return route.continue()
    state.blockedExternal.push({ method: request.method(), origin: url.origin, path: url.pathname })
    return route.abort()
  })
  await context.route('**/capabilities', route => json(route, 200, {
    authMode: 'bff-v1', githubTokenInBrowser: false, authProvider: 'oauth_app', repositoryInstallationRequired: false
  }))
  await context.route('**/session', route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const actor = actorFor(request.headers()['x-tronide-session'])
    state.events.push({ event: 'session-' + request.method(), actor, at: Date.now() })
    if (request.method() === 'DELETE') {
      state.revoked.push(actor)
      return route.fulfill({ status: 204, headers: cors })
    }
    if (!['A', 'B'].includes(actor) || state.revoked.includes(actor)) return json(route, 401, { error: 'invalid_session' })
    return json(route, 200, { login: actors[actor as 'A' | 'B'].login, repositoryInstallationRequired: false })
  })
  await context.route('**/installations', route => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : json(route, 200, { provider: 'oauth_app', required: false, installed: true, installations: [] }))
  await context.route('**/oauth/start?**', route => {
    const actor: 'A' | 'B' = state.oauthFlows++ === 0 ? 'A' : 'B'
    const channel = new URL(route.request().url()).searchParams.get('channel')
    state.events.push({ event: 'public-oauth-popup', actor, at: Date.now() })
    const data = { source: 'tronide-github-oauth', channel, ...actors[actor] }
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Synthetic OAuth ${actor}</title><h1>Synthetic account ${actor}</h1><button id="approve">Approve synthetic account ${actor}</button><script>document.getElementById('approve').onclick=()=>opener.postMessage(${JSON.stringify(data)},${JSON.stringify(origin)})</script>` })
  })
  await context.route('**/api/repos/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const actor = actorFor(request.headers()['x-tronide-session'])
    // The supported BFF URL can include a reverse-proxy prefix.
    const repositoryPath = url.pathname.slice(url.pathname.indexOf('/api/repos/'))
    const entry: any = { method: request.method(), path: repositoryPath, transportPath: url.pathname, query: url.search, actor, at: Date.now() }
    state.requests.push(entry)
    if (request.method() === 'PUT') {
      entry.body = request.postDataJSON()
      entry.decodedContent = Buffer.from(entry.body.content || '', 'base64').toString('utf8')
      state.puts.push(entry)
      if (repositoryPath !== apiPath || !['A', 'B'].includes(actor) || state.revoked.includes(actor)) return json(route, 401, { message: 'Synthetic session rejected' })
      return json(route, 201, { commit: { sha: 'd'.repeat(40) } })
    }
    if (request.method() !== 'GET') return json(route, 405, { message: 'Synthetic method not allowed' })
    if (!['A', 'B'].includes(actor) || state.revoked.includes(actor)) return json(route, 401, { message: 'Synthetic session rejected' })
    if (repositoryPath === apiPath) {
      state.lookupActor = actor
      state.lookupHeld = true
      state.events.push({ event: 'existing-file-GET-accepted-before-hold', actor, at: Date.now() })
      await lookupReady
      // This read was accepted while A was valid. Delaying its already-produced
      // response models network latency; it is not a new post-revocation request.
      state.lookupReturned = true
      return json(route, 200, { type: 'file', encoding: 'base64', size: 16, content: Buffer.from('existing remote\n').toString('base64'), sha: 'e'.repeat(40) })
    }
    if (repositoryPath === '/api/repos/fixture/repo/contents') return json(route, 200, [])
    return json(route, 404, { message: 'Synthetic file not found' })
  })
  try {
    await gotoHome(page)
    state.beforeVersion = (await page.evaluate(async () => (await (await fetch('/ver.txt', { cache: 'no-store' })).text()))).trim()
    if (process.env.TRONIDE_EXPECTED_VERSION) expect(state.beforeVersion, 'The deployment version must remain explicitly pinned').toBe(process.env.TRONIDE_EXPECTED_VERSION)
    await connect(page, 'A')
    // Existing public OAuth fixture uses the same bounded normal-completion
    // wait for HomeActionGate's 650ms cooldown. This precedes the held boundary.
    await page.waitForTimeout(700)
    await ensureFilePanel(page)
    await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: sourcePath, mimeType: 'text/plain', buffer: Buffer.from(state.sourceContent) })
    await page.locator('[data-id="treeViewLitreeViewItem' + sourcePath + '"]').click()
    await expect.poll(() => readSavedFile(page, sourcePath)).toBe(state.sourceContent)
    await expect.poll(() => getEditorText(page)).toBe(state.sourceContent)
    state.workspace = await page.locator('#workspacesSelect').inputValue()
    state.phase = 'public OAuth A and actual uploaded file ready'
    return release
  } catch (error) {
    release()
    throw error
  }
}

test.afterEach(async ({ page }, info) => {
  const state = observations.get(info.testId)
  if (!state) return
  state.finalUrl = page.url()
  state.finalActor = await currentActor(page).catch(() => 'UNAVAILABLE')
  state.afterVersion = await page.evaluate(async () => (await (await fetch('/ver.txt', { cache: 'no-store' })).text()).trim()).catch(() => 'UNAVAILABLE')
  state.versionDrift = Boolean(state.beforeVersion && state.afterVersion !== state.beforeVersion)
  state.visibleFeedback = await page.locator('body').innerText().catch(() => 'UNAVAILABLE')
  await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(state, null, 2))
  await page.screenshot({ path: info.outputPath('final.png'), fullPage: true }).catch(() => {})
  observations.delete(info.testId)
  if (state.beforeVersion) expect(state.versionDrift, 'Deployment changed during this case; classify as environment drift, not a product failure').toBe(false)
})

const cases: { mode: Mode, repeat?: number }[] = [
  { mode: 'normal' }, { mode: 'disconnect-only' },
  { mode: 'identity-change', repeat: 1 }, { mode: 'identity-change', repeat: 2 }
]
for (const item of cases) {
  test('GitHub pending file commit identity boundary: ' + item.mode + (item.repeat ? ' ' + item.repeat : ''), async ({ page, context, baseURL }, info) => {
    const state: any = {
      mode: item.mode,
      repeat: item.repeat || 1,
      phase: 'setup',
      oauthFlows: 0,
      lookupHeld: false,
      lookupReturned: false,
      lookupActor: null,
      sourceContent: `QA P1 synthetic source for ${item.mode} ${item.repeat || 1}\n`,
      requests: [],
      puts: [],
      events: [],
      revoked: [],
      blockedExternal: [],
      pageErrors: []
    }
    observations.set(info.testId, state)
    page.on('pageerror', error => state.pageErrors.push(error.message))
    const release = await prepare(page, context, baseURL!, state)
    try {
      await page.locator('.homeIcon[role="button"]').click()
      const advanced = page.locator('[data-id="landingAdvancedToolsToggle"]')
      if (await advanced.getAttribute('aria-expanded') !== 'true') await advanced.click()
      const button = page.locator('[data-id="landingGithubTokenCommit"]')
      const originalTrigger = await button.elementHandle()
      expect(originalTrigger).toBeTruthy()
      await button.click()
      await expect(page.locator('#prompt_text')).toBeVisible()
      await page.locator('#prompt_text').fill(destination)
      await page.locator('#modal-footer-ok').click()
      await expect.poll(() => state.lookupHeld).toBe(true)
      expect(state.lookupActor).toBe('A')
      expect(state.puts).toHaveLength(0)
      expect(await originalTrigger!.evaluate(element => element.getAttribute('aria-busy'))).toBe('true')
      state.phase = 'actual destination GET held after source/approval capture, no PUT yet'

      if (item.mode !== 'normal') {
        await disconnect(page)
        await expect.poll(() => state.revoked.includes('A')).toBe(true)
        state.events.push({ event: 'public-disconnect-complete', actor: await currentActor(page), at: Date.now() })
      }
      if (item.mode === 'identity-change') {
        await connect(page, 'B')
        state.events.push({ event: 'different-public-identity-connected', actor: await currentActor(page), at: Date.now() })
      }
      state.actorBeforeRelease = await currentActor(page)
      state.phase = 'business boundary ready; releasing previously accepted GET'
      release()
      await expect.poll(() => state.lookupReturned).toBe(true)
      // Retain the original public DOM trigger across a Home-panel rerender.
      // Its gate removes aria-busy only after this exact commit promise settles;
      // checking a newly-rendered button could falsely conclude the write ended.
      await expect.poll(() => originalTrigger!.evaluate(element => element.getAttribute('aria-busy')), { timeout: 15000 }).not.toBe('true')
      state.phase = 'actual original public commit action settled'
      state.settledActor = await currentActor(page)
      state.completedPuts = state.puts.map((entry: any) => ({ actor: entry.actor, path: entry.path, body: entry.body, decodedContent: entry.decodedContent }))
      if (item.mode === 'normal') {
        expect(state.puts).toHaveLength(1)
        expect(state.puts[0]).toMatchObject({ actor: 'A', path: apiPath, decodedContent: state.sourceContent, body: { branch: 'main', sha: 'e'.repeat(40) } })
        expect(state.settledActor).toBe('A')
      } else {
        expect(state.settledActor).toBe(item.mode === 'disconnect-only' ? 'NONE' : 'B')
        expect(state.puts, 'A pending file-commit approval must not create a later PUT after Disconnect or under a different GitHub identity').toHaveLength(0)
        const feedback = page.locator('[data-shared="tooltipPopup"]').filter({ hasText: changedMessage })
        await expect(feedback).toBeVisible()
        state.blockedFeedback = await feedback.innerText()
      }
      if (item.mode === 'identity-change') {
      // A new explicit click and destination confirmation is new authority:
      // the old operation must not poison the new account's normal workflow.
        state.phase = 'old intent rejected; starting a new public commit under B'
        const freshButton = page.locator('[data-id="landingGithubTokenCommit"]')
        await expect(freshButton).toBeEnabled()
        const freshTrigger = await freshButton.elementHandle()
        expect(freshTrigger).toBeTruthy()
        await freshButton.click()
        await expect(page.locator('#prompt_text')).toBeVisible()
        await page.locator('#prompt_text').fill(destination)
        await page.locator('#modal-footer-ok').click()
        await expect.poll(() => state.puts.length).toBe(1)
        await expect.poll(() => freshTrigger!.evaluate(element => element.getAttribute('aria-busy'))).not.toBe('true')
        expect(state.puts[0]).toMatchObject({ actor: 'B', path: apiPath, decodedContent: state.sourceContent, body: { branch: 'main', sha: 'e'.repeat(40) } })
        expect(await currentActor(page)).toBe('B')
        expect(await readSavedFile(page, sourcePath)).toBe(state.sourceContent)
        await page.getByRole('button', { name: 'Open notifications', exact: true }).click()
        await expect(page.locator('[data-id="headerNotificationsPanel"]')).toContainText('fixture/repo:identity-target.txt')
        state.recovery = { actor: 'B', puts: state.puts.length, content: state.puts[0].decodedContent, notification: await page.locator('[data-id="headerNotificationsPanel"]').innerText() }
      }
      state.phase = 'verified expected outbound boundary'
    } finally { release() }
  })
}
