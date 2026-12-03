import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome } from './helpers'

async function seed (oldTab: Page, locale: string) {
  await oldTab.goto('/release-notes.html', { waitUntil: 'domcontentloaded' })
  await oldTab.addScriptTag({ url: '/assets/js/browserfs.min.js' })
  await oldTab.evaluate(async locale => {
    const bfs = (window as any).BrowserFS
    const legacy = await new Promise<any>((resolve, reject) => bfs.getFileSystem({ fs: 'LocalStorage' }, (error: any, value: any) => error ? reject(error) : resolve(value)))
    bfs.initialize(legacy)
    const fs = bfs.BFSRequire('fs')
    for (const name of ['/.workspaces', '/.workspaces/qa221-oldtab', '/.workspaces/qa221-oldtab/empty']) fs.mkdirSync(name)
    fs.writeFileSync('/.workspaces/qa221-oldtab/A.txt', 'original legacy bytes')
    // QA250 #145: unchanged sibling workspaces must not be duplicated.
    fs.mkdirSync('/.workspaces/zz-unchanged')
    fs.writeFileSync('/.workspaces/zz-unchanged/Keep.txt', 'unchanged legacy bytes')
    localStorage.setItem('tronide.locale', locale)
  }, locale)
}
async function changeLegacy (oldTab: Page, value = 'late old-tab edit') {
  return oldTab.evaluate(value => {
    const bfs = (window as any).BrowserFS; const fs = bfs.BFSRequire('fs')
    fs.writeFileSync('/.workspaces/qa221-oldtab/A.txt', value)
    fs.writeFileSync('/.workspaces/qa221-oldtab/QA_OldTab.sol', 'contract QA_OldTab {}')
    fs.writeFileSync('/.workspaces/qa221-oldtab/odd\\name.bin', bfs.BFSRequire('buffer').Buffer.from([0, 128, 255]))
    return Object.entries(localStorage).filter(([key]) => key === '/' || /^[a-f0-9-]{36}$/.test(key))
  }, value)
}
async function prepare (page: Page, oldTab: Page, locale = 'en') {
  await seed(oldTab, locale)
  await blockCompilerSources(page)
  await gotoHome(page)
  await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
  await page.evaluate(async () => {
    const w = window as any
    w.remixFileSystem.writeFileSync('/.workspaces/qa221-oldtab/A.txt', 'new active bytes must remain')
    await w.tronideWorkspaceStorage.whenIdle()
  })
  const entries = await changeLegacy(oldTab)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  await expect(page.locator('#tronide-legacy-recovery')).toBeVisible()
  await page.evaluate(() => { const w = window as any; w.__qaActiveRoot = w.remixFileSystem.getRootFS() })
  return entries
}
async function copies (page: Page) {
  return page.evaluate(() => (window as any).remixFileSystem.readdirSync('/.workspaces').filter((name: string) => name.includes('-legacy-recovered-')))
}
async function inspect (page: Page, workspace: string) {
  return page.evaluate(async workspace => {
    const w = window as any; const fs = w.remixFileSystem
    // A recovered workspace is intentionally cold after reload. Inspect via
    // the asynchronous filesystem reader, not an eager-mirror-only sync peek.
    const read = (name: string, encoding: string | null = 'utf8') => new Promise<any>((resolve, reject) => fs.readFile(name, { encoding }, (error: any, value: any) => error ? reject(error) : resolve(value)))
    const root = '/.workspaces/' + workspace
    return { active: await read('/.workspaces/qa221-oldtab/A.txt'), recovered: await read(root + '/A.txt'), added: await read(root + '/QA_OldTab.sol'), binary: Array.from(await read(root + '/odd%5Cname.bin', null)), empty: await new Promise((resolve, reject) => fs.readdir(root + '/empty', (error: any, value: any) => error ? reject(error) : resolve(value))), mode: w.tronideWorkspaceStorage.mode }
  }, workspace)
}
for (const [locale, label] of [['en', 'Recover legacy changes'], ['zh-CN', '恢复旧版改动'], ['zh-TW', '復原舊版變更']]) {
  test(`QA221 #3 @gate: ${locale} recovers actual old-tab writes into separate durable workspaces`, async ({ page, context }, info) => {
    test.setTimeout(120000)
    const oldTab = await context.newPage()
    const entries = await prepare(page, oldTab, locale)
    const action = page.locator('[data-id="recoverLegacyChanges"]')
    await expect(action).toHaveText(label)
    await expect.poll(() => copies(page)).toEqual([])
    await action.click()
    await expect(action).toHaveText(locale === 'en' ? 'Reload' : locale === 'zh-CN' ? '重新加载' : '重新載入', { timeout: 30000 })
    const recovered = await copies(page); expect(recovered).toHaveLength(1)
    const values = await inspect(page, recovered[0])
    expect(values).toEqual({ active: 'new active bytes must remain', recovered: 'late old-tab edit', added: 'contract QA_OldTab {}', binary: [0, 128, 255], empty: [], mode: 'indexeddb-mirror' })
    expect(await page.evaluate(() => (window as any).__qaActiveRoot === (window as any).remixFileSystem.getRootFS())).toBe(true)
    expect(await oldTab.evaluate(entries => entries.every(([key, value]) => localStorage.getItem(key) === value), entries)).toBe(true)
    await action.click()
    await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
    await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
    // Verify the public selection actually opens the recovered cold workspace
    // before any inspection has hydrated it behind the UI.
    await page.locator('#workspacesSelect').selectOption(recovered[0])
    await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText(recovered[0])
    expect(await inspect(page, recovered[0])).toEqual(values)
    await page.locator('#workspacesSelect').selectOption('qa221-oldtab')
    await expect(page.locator('[data-id="headerWorkspaceDropdown"]')).toContainText('qa221-oldtab')
    expect(await page.locator('#workspacesSelect option').allTextContents()).toContain(recovered[0])
    expect(await copies(page)).toEqual(recovered)
    await expect(page.locator('#tronide-migration-names')).toContainText('odd%5Cname.bin')
    await changeLegacy(oldTab, 'later old-tab edit')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#tronide-legacy-recovery')).toBeVisible()
    expect(await inspect(page, recovered[0])).toEqual(values)
    await page.screenshot({ path: info.outputPath('two-recovery-notices-' + locale + '.png') })
    await page.locator('[data-id="legacyRecoveryClose"]').click()
    await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
    await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
    await changeLegacy(oldTab, 'new drift after dismissed fingerprint')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expect(page.locator('#tronide-legacy-recovery')).toBeVisible()
    expect(await copies(page)).toEqual(recovered)
    await oldTab.reload({ waitUntil: 'domcontentloaded' })
    await expect(oldTab.locator('[data-id="releaseNotesV240"]')).toContainText(locale === 'en' ? 'After upgrading, close or refresh every older TRON IDE tab' : locale === 'zh-CN' ? '升级后，请关闭或刷新所有旧版 TRON IDE 标签页' : '升級後，請關閉或重新整理所有舊版 TRON IDE 分頁')
  })
}

test('QA221 #3 @gate: preview drift and actual mirror write failure preserve current work and allow recovery retry', async ({ page, context }) => {
  test.setTimeout(120000)
  const oldTab = await context.newPage()
  await prepare(page, oldTab)
  await changeLegacy(oldTab, 'newer than preview')
  const action = page.locator('[data-id="recoverLegacyChanges"]')
  await action.click()
  await expect(page.locator('[data-id="legacyRecoveryResult"]')).toContainText('Legacy files changed again')
  expect(await copies(page)).toEqual([])
  await page.evaluate(() => {
    const w = window as any; const root = w.remixFileSystem.getRootFS(); const open = root.openSync
    root.openSync = function (name: string, ...args: any[]) {
      if (name.includes('-legacy-recovered-') && name.endsWith('/QA_OldTab.sol')) throw new Error('synthetic actual mirror copy failure')
      return open.call(this, name, ...args)
    }
    w.__qaRestoreRecoveryWrite = () => { root.openSync = open }
  })
  await action.click()
  await expect(page.locator('#tronide-legacy-recovery summary')).toContainText('could not finish')
  await expect(page.locator('[data-id="legacyRecoveryResult"]')).toContainText('synthetic actual mirror copy failure')
  const partial = await copies(page); expect(partial).toHaveLength(1)
  expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa221-oldtab/A.txt', 'utf8'))).toBe('new active bytes must remain')
  await page.evaluate(() => (window as any).__qaRestoreRecoveryWrite())
  await action.click(); await expect(action).toHaveText('Reload', { timeout: 30000 })
  const complete = (await copies(page)).filter((name: string) => !partial.includes(name)); expect(complete).toHaveLength(1)
  expect((await inspect(page, complete[0])).recovered).toBe('newer than preview')
  await action.click(); await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
  expect((await inspect(page, complete[0])).recovered).toBe('newer than preview')
  expect((await copies(page)).sort()).toEqual([...partial, ...complete].sort())
})

test('QA221 #3 @gate: native marker commit abort stays visible until durable retry, without duplicate recovery', async ({ page, context }) => {
  test.setTimeout(120000)
  const oldTab = await context.newPage()
  const entries = await prepare(page, oldTab)
  await page.evaluate(async () => {
    const w = window as any
    await w.tronideWorkspaceStorage.whenIdle()
    const backend = w.remixFileSystem.getRootFS()._async
    const write = backend.writeFile
    backend.writeFile = function (name: string, ...args: any[]) {
      if (name === '/.tronide-workspace-storage-v1') {
        backend.writeFile = write
        const begin = backend.store.beginTransaction
        backend.store.beginTransaction = function (mode: string) {
          const transaction = begin.call(this, mode)
          if (mode === 'readwrite') {
            backend.store.beginTransaction = begin
            const commit = transaction.commit
            transaction.commit = callback => {
              w.__qaMarkerAborted = true
              transaction.tx.abort(); commit(callback)
            }
          }
          return transaction
        }
      }
      return write.call(this, name, ...args)
    }
  })
  const action = page.locator('[data-id="recoverLegacyChanges"]')
  await action.click()
  await expect(page.locator('#tronide-legacy-recovery summary')).toContainText('could not finish')
  await expect(page.locator('[data-id="workspaceStorageStatusMessage"]')).toContainText('Local save failed')
  expect(await page.evaluate(() => (window as any).__qaMarkerAborted)).toBe(true)
  const recovered = await copies(page); expect(recovered).toHaveLength(1)
  const values = await inspect(page, recovered[0])
  await action.click()
  await expect(page.locator('#tronide-legacy-recovery')).toBeVisible()
  await expect(page.locator('#tronide-legacy-recovery summary')).toContainText('could not finish')
  await expect(page.locator('[data-id="legacyRecoveryResult"]')).toContainText(recovered[0])
  expect(await copies(page)).toEqual(recovered)
  await page.locator('[data-id="workspaceStorageStatusRetry"]').click()
  await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
  await action.click()
  await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
  expect(await copies(page)).toEqual(recovered)
  expect(await inspect(page, recovered[0])).toEqual(values)
  expect(await oldTab.evaluate(entries => entries.every(([key, value]) => localStorage.getItem(key) === value), entries)).toBe(true)
})

test('QA263 on-demand legacy copy load failure keeps both snapshots and allows a real retry @gate', async ({ page, context }) => {
  const oldTab = await context.newPage()
  let loads = 0
  await page.route('**/workspace-legacy-recovery-copy*.js*', route => { loads++; return route.abort() })
  const entries = await prepare(page, oldTab)
  expect(loads).toBe(0)
  const action = page.locator('[data-id="recoverLegacyChanges"]')
  await action.click()
  await expect(page.locator('#tronide-legacy-recovery summary')).toContainText('could not finish')
  expect(loads).toBe(1)
  expect(await copies(page)).toEqual([])
  expect(await page.evaluate(() => (window as any).remixFileSystem.readFileSync('/.workspaces/qa221-oldtab/A.txt', 'utf8'))).toBe('new active bytes must remain')
  expect(await oldTab.evaluate(entries => entries.every(([key, value]) => localStorage.getItem(key) === value), entries)).toBe(true)
  await page.unroute('**/workspace-legacy-recovery-copy*.js*')
  await action.click()
  await expect(action).toHaveText('Reload', { timeout: 30000 })
  const recovered = await copies(page); expect(recovered).toHaveLength(1)
  const values = await inspect(page, recovered[0])
  expect(values).toEqual({ active: 'new active bytes must remain', recovered: 'late old-tab edit', added: 'contract QA_OldTab {}', binary: [0, 128, 255], empty: [], mode: 'indexeddb-mirror' })
  await action.click()
  await page.locator('[data-id="headerWorkspaceDropdown"]').waitFor()
  await expect(page.locator('#tronide-legacy-recovery')).toHaveCount(0)
  expect(await inspect(page, recovered[0])).toEqual(values)
})
