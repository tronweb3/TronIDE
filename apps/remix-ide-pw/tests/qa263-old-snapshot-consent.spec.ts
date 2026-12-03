import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, createFile, setEditorText, saveCurrentFile, readSavedFile, dismissAnalyticsConsent } from './helpers'

const name = 'qa263-old-snapshot'
const file = `/.workspaces/${name}/A.txt`
async function seed (page: Page) {
  await page.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await page.addScriptTag({ url: '/assets/js/browserfs.min.js' })
  await page.evaluate(file => new Promise<void>((resolve, reject) => {
    const b = (window as any).BrowserFS
    b.getFileSystem({ fs: 'LocalStorage' }, (err: any, root: any) => {
      if (err) return reject(err)
      b.initialize(root); const fs = b.BFSRequire('fs')
      fs.mkdirSync('/.workspaces'); fs.mkdirSync('/.workspaces/qa263-old-snapshot'); fs.writeFileSync(file, 'previous local bytes')
      resolve()
    })
  }), file)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('qa263-native-off') === 'yes') Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
  })
}
async function read (page: Page, path = file) { return page.evaluate(path => (window as any).remixFileSystem.readFileSync(path, 'utf8'), path) }
async function confirmSnapshot (page: Page, homeVisible = true) {
  const choice = page.locator('[data-id="workspaceRecoveryLegacy"]')
  await expect(choice).toBeVisible(); await choice.click()
  await expect(page.locator('[data-id="workspaceRecoveryLegacyWarning"]')).toContainText(/latest|newer/i)
  await expect(page.locator('[data-id="workspaceRecoveryLegacyCancel"]')).toBeFocused()
  await page.locator('[data-id="workspaceRecoveryLegacyConfirm"]').click()
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeAttached({ timeout: 30000 })
  if (homeVisible) await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30000 })
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('legacy-localstorage')
}

test('QA263 returned: explicit old snapshot consent preserves editable bytes across reload and later migration', async ({ page }) => {
  test.setTimeout(120000)
  await seed(page); await page.evaluate(() => sessionStorage.setItem('qa263-native-off', 'yes')); await blockCompilerSources(page)
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  const choice = page.locator('[data-id="workspaceRecoveryLegacy"]'); await expect(choice).toBeVisible()
  await choice.click(); await page.locator('[data-id="workspaceRecoveryLegacyCancel"]').click()
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  await confirmSnapshot(page)
  await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText(/snapshot|previous/i)
  expect(await read(page)).toBe('previous local bytes')
  await page.evaluate(file => (window as any).remixFileSystem.writeFileSync(file, 'edited old snapshot'), file)
  await page.reload({ waitUntil: 'domcontentloaded' })
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  await confirmSnapshot(page); expect(await read(page)).toBe('edited old snapshot')
  await page.evaluate(() => sessionStorage.removeItem('qa263-native-off'))
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.locator('[data-id="landingWorkspaceStatus"]').waitFor()
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage.mode)).toBe('indexeddb-mirror')
  expect(await read(page)).toBe('edited old snapshot')
})

test('QA263 returned: newer native data remains intact and edits to old snapshot are recoverable separately', async ({ page }) => {
  test.setTimeout(150000)
  await seed(page); await blockCompilerSources(page); await gotoHome(page)
  await page.evaluate(async file => {
    const w = window as any; w.remixFileSystem.writeFileSync(file, 'newer native bytes'); await w.tronideWorkspaceStorage.whenIdle()
    localStorage.removeItem('tronide_workspace_storage_state_v1'); sessionStorage.setItem('qa263-native-off', 'yes')
  }, file)
  await page.reload({ waitUntil: 'domcontentloaded' }); await confirmSnapshot(page)
  expect(await read(page)).toBe('previous local bytes')
  await page.evaluate(file => (window as any).remixFileSystem.writeFileSync(file, 'editable snapshot bytes'), file)
  await page.evaluate(() => sessionStorage.removeItem('qa263-native-off'))
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  expect(await read(page)).toBe('newer native bytes')
  await expect(page.locator('#tronide-legacy-recovery')).toBeVisible()
  await page.locator('[data-id="recoverLegacyChanges"]').click()
  await expect(page.locator('[data-id="recoverLegacyChanges"]')).toHaveText('Reload', { timeout: 30000 })
  const recovered = await page.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces').filter((v: string) => v.startsWith('qa263-old-snapshot-legacy-recovered-')))
  expect(recovered).toHaveLength(1)
  const copied = await page.evaluate(async name => {
    const fs = (window as any).remixFileSystem
    return new Promise((resolve, reject) => fs.readFile('/.workspaces/' + name + '/A.txt', 'utf8', (err: any, data: string) => err ? reject(err) : resolve(data)))
  }, recovered[0])
  expect(copied).toBe('editable snapshot bytes'); expect(await read(page)).toBe('newer native bytes')
})

test('QA263 returned: failed lazy recovery notice remains visible and retries without replacing native files', async ({ page }) => {
  test.setTimeout(120000)
  await seed(page); await blockCompilerSources(page); await gotoHome(page)
  await page.evaluate(async file => {
    const w = window as any; w.remixFileSystem.writeFileSync(file, 'native remains'); await w.tronideWorkspaceStorage.whenIdle()
    const b = w.BrowserFS
    const root = await new Promise<any>((resolve, reject) => b.getFileSystem({ fs: 'LocalStorage' }, (err: any, fs: any) => err ? reject(err) : resolve(fs)))
    const fs = new (b.BFSRequire('fs').FS)(); fs.initialize(root); fs.writeFileSync(file, 'older tab changed snapshot')
    localStorage.removeItem('usageIntroductionModalOpened')
  }, file)
  await page.route('**/workspace-startup-notices*.js*', route => route.abort())
  await page.reload({ waitUntil: 'domcontentloaded' })
  const warning = page.locator('[data-id="startupNoticesUnavailable"]')
  await expect(warning).toContainText('Could not check previous workspace changes')
  const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
  await expect(intro).toBeVisible(); await intro.click({ timeout: 10000 })
  await expect(warning).toBeVisible()
  expect(await read(page)).toBe('native remains')
  await page.unroute('**/workspace-startup-notices*.js*'); await warning.getByRole('button', { name: 'Retry' }).click()
  await expect(warning).toHaveCount(0); await expect(page.locator('#tronide-legacy-recovery')).toBeVisible()
  expect(await read(page)).toBe('native remains')
})

test('QA263 returned: unchanged legacy snapshot does not download recovery notice UI during normal startup', async ({ page }) => {
  let downloads = 0
  page.on('request', request => { if (/workspace-startup-notices[^/]*\.js/.test(request.url())) downloads++ })
  await seed(page); await blockCompilerSources(page); await gotoHome(page)
  await expect(page.locator('[data-id="startupNoticesUnavailable"]')).toHaveCount(0)
  await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
  expect(downloads).toBe(0); expect(await read(page)).toBe('previous local bytes')
})

test('QA263 returned: failed snapshot recovery chunk can be retried on the same page without changing old data', async ({ page }) => {
  test.setTimeout(120000)
  await seed(page); await page.evaluate(() => sessionStorage.setItem('qa263-native-off', 'yes')); await blockCompilerSources(page)
  const chunk = /workspace-startup-recovery\.[^/]+\.js(?:\?|$)/
  await page.route(chunk, route => route.abort())
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="workspaceRecoveryLegacy"]').click()
  await page.locator('[data-id="workspaceRecoveryLegacyConfirm"]').click()
  await expect(page.locator('[data-id="workspaceRecoveryStatus"]')).toContainText('Recovery failed')
  expect(await page.evaluate(() => (window as any).tronideWorkspaceStorage)).toBeUndefined()
  await page.unroute(chunk)
  await page.locator('[data-id="workspaceRecoveryLegacyConfirm"]').click()
  await expect(page.locator('[data-id="landingWorkspaceStatus"]')).toBeVisible({ timeout: 30000 })
  expect(await read(page)).toBe('previous local bytes')
})

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`QA263 returned: explicit snapshot allows the first-run modal and real editor save at ${viewport.width}px`, async ({ page }, info) => {
    test.setTimeout(120000)
    await page.setViewportSize(viewport)
    await seed(page); await page.evaluate(() => sessionStorage.setItem('qa263-native-off', 'yes')); await blockCompilerSources(page)
    await page.goto('/', { waitUntil: 'domcontentloaded' }); await confirmSnapshot(page)
    await dismissAnalyticsConsent(page)
    const intro = page.locator('.usage-introduction-modal .btns-wrapper button')
    await expect(intro).toBeVisible(); await page.screenshot({ path: info.outputPath('first-run-modal.png'), animations: 'disabled' }); await intro.click({ timeout: 10000 })
    const bytes = 'QA263 visible editor save\nUnicode 测试\n'
    await createFile(page, 'edited-263.txt'); await setEditorText(page, bytes); await saveCurrentFile(page, 'edited-263.txt', bytes)
    expect(await readSavedFile(page, 'edited-263.txt')).toBe(bytes)
    await page.reload({ waitUntil: 'domcontentloaded' }); await confirmSnapshot(page, false)
    expect(await readSavedFile(page, 'edited-263.txt')).toBe(bytes)
    expect(await read(page)).toBe('previous local bytes')
  })
}
