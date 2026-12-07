import { test, expect, Page } from '@playwright/test'
import { blockCompilerSources, gotoHome, ensureFilePanel } from './helpers'

async function setup (page: Page) {
  await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
  const folder = page.locator('[data-id="treeViewLitreeViewItemcontracts"]')
  if (await folder.getAttribute('aria-expanded') === 'true') await page.locator('[data-id="treeViewDivtreeViewItemcontracts"]').click()
  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  // Use the existing collapsed contracts folder. Hold one real native directory
  // read snapshot; no React dispatch, private provider, or synthetic tree data.
  await page.evaluate(() => {
    const w = window as any; const fs = w.remixFileSystem; const original = fs.readdir
    const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    const target = '/.workspaces/' + workspace + '/contracts'
    w.qa79 = { count: 0, held: false, released: false, snapshot: null, reads: [] }
    fs.readdir = function (path, callback) {
      const stack = new Error().stack
      return original.call(this, path, (error, names) => {
        if (String(path).replace(/^\/?/, '/') === target) w.qa79.reads.push({ stack, names: [...(names || [])] })
        if (String(path).replace(/^\/?/, '/') === target && ++w.qa79.count === 1) {
          w.qa79.held = true; w.qa79.snapshot = names
          w.qa79.release = () => { w.qa79.released = true; callback(error, names) }
        } else callback(error, names)
      })
    }
  })
  await page.locator('[data-id="treeViewDivtreeViewItemcontracts"]').click()
  await expect.poll(() => page.evaluate(() => (window as any).qa79.held)).toBe(true)
}
for (const folder of [false, true]) {
  test(`QA250 #79 late directory read keeps an in-progress ${folder ? 'folder' : 'file'} name and focus`, async ({ page }, info) => {
    await setup(page)
    await page.locator(`[data-id="fileExplorerNewFilecreateNew${folder ? 'Folder' : 'File'}"]`).click()
    const input = page.getByRole('textbox', { name: folder ? 'Folder name' : 'File name', exact: true })
    await expect(input).toBeFocused(); await input.fill(folder ? '新建草稿79' : 'Draft79.sol')
    await page.evaluate(async () => {
      (window as any).qa79.release()
      // Observe the React commit after the native callback, not the old DOM
      // that is still visible synchronously when the callback returns.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    await expect(input).toBeVisible(); await expect(input).toHaveText(folder ? '新建草稿79' : 'Draft79.sol'); await expect(input).toBeFocused()
    await input.press('Escape'); await expect(input).toHaveCount(0)
    const evidence = await page.evaluate(() => {
      const w = window as any; const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
      return { count: w.qa79.count, released: w.qa79.released, snapshot: w.qa79.snapshot, reads: w.qa79.reads, children: w.remixFileSystem.readdirSync('/.workspaces/' + workspace + '/contracts') }
    })
    expect(evidence.children).not.toContain(folder ? '新建草稿79' : 'Draft79.sol')
    await info.attach('native-directory-read', { body: JSON.stringify(evidence), contentType: 'application/json' })
  })
}
test('QA250 #79 older directory snapshot cannot hide a newly created file', async ({ page }, info) => {
  await setup(page)
  await page.locator('[data-id="fileExplorerNewFilecreateNewFile"]').click()
  const input = page.getByRole('textbox', { name: 'File name', exact: true })
  await input.fill('Fresh79.sol'); await input.press('Enter')
  const file = page.locator('[data-id="treeViewLitreeViewItemcontracts/Fresh79.sol"]')
  await expect(file).toBeVisible()
  await page.evaluate(async () => {
    (window as any).qa79.release()
    // Observe the React commit after the native callback, not the old DOM
    // that is still visible synchronously when the callback returns.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await info.attach('native-directory-diagnostic', { body: JSON.stringify(await page.evaluate(() => (window as any).qa79)), contentType: 'application/json' })
  await expect(file).toBeVisible()
  const evidence = await page.evaluate(() => {
    const w = window as any; const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
    return { count: w.qa79.count, released: w.qa79.released, snapshot: w.qa79.snapshot, reads: w.qa79.reads, exists: w.remixFileSystem.existsSync('/.workspaces/' + workspace + '/contracts/Fresh79.sol') }
  })
  expect(evidence.exists).toBe(true); expect(evidence.snapshot).not.toContain('Fresh79.sol')
  await info.attach('native-directory-read', { body: JSON.stringify(evidence), contentType: 'application/json' })
})

for (const nested of [false, true]) {
  for (const folder of [false, true]) {
    test(`QA250 #79 latest queued refresh preserves ${nested ? 'nested' : 'root'} ${folder ? 'folder' : 'file'} draft`, async ({ page }, info) => {
      await blockCompilerSources(page); await gotoHome(page); await ensureFilePanel(page)
      if (nested) {
        const row = page.locator('[data-id="treeViewLitreeViewItemcontracts"]')
        if (await row.getAttribute('aria-expanded') === 'true') await page.locator('[data-id="treeViewDivtreeViewItemcontracts"]').click()
        await expect(row).toHaveAttribute('aria-expanded', 'false')
        await page.locator('[data-id="treeViewDivtreeViewItemcontracts"]').click()
        await expect(page.locator('[data-id="treeViewLitreeViewItemcontracts/1_Storage.sol"]')).toBeVisible()
      }
      await page.evaluate(nested => {
        const w = window as any; const fs = w.remixFileSystem; const original = fs.readdir
        const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
        const target = '/.workspaces/' + workspace + (nested ? '/contracts' : '')
        w.qa79Queue = { armed: false, held: false, released: false, readsAfterRelease: 0 }
        fs.readdir = function (path, callback) {
          return original.call(this, path, (error, names) => {
            if (String(path).replace(/^\/?/, '/').replace(/\/$/, '') === target) {
              if (w.qa79Queue.released) w.qa79Queue.readsAfterRelease++
              if (w.qa79Queue.armed) {
                w.qa79Queue.armed = false; w.qa79Queue.held = true
                w.qa79Queue.release = () => { w.qa79Queue.released = true; callback(error, names) }
                return
              }
            }
            callback(error, names)
          })
        }
      }, nested)
      const create = async (name: string, hold: boolean) => {
        await page.locator('[data-id="fileExplorerNewFilecreateNewFile"]').click()
        const input = page.getByRole('textbox', { name: 'File name', exact: true })
        await expect(input).toBeFocused(); await input.fill(name)
        if (hold) await page.evaluate(() => { (window as any).qa79Queue.armed = true })
        await input.press('Enter'); await expect(input).toHaveCount(0)
        await expect.poll(() => page.evaluate(({ nested, name }) => {
          const w = window as any; const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
          return w.remixFileSystem.existsSync('/.workspaces/' + workspace + (nested ? '/contracts/' : '/') + name)
        }, { nested, name })).toBe(true)
      }
      await create('First79.sol', true)
      await expect.poll(() => page.evaluate(() => (window as any).qa79Queue.held)).toBe(true)
      // The second real write queues an event behind the held first event. The
      // draft opens before that queued event starts its NEWER directory read.
      await create('Second79.sol', false)
      await page.locator(`[data-id="fileExplorerNewFilecreateNew${folder ? 'Folder' : 'File'}"]`).click()
      const draft = page.getByRole('textbox', { name: folder ? 'Folder name' : 'File name', exact: true })
      await expect(draft).toBeFocused(); await draft.fill(folder ? '草稿79' : 'Unsaved79.sol')
      await page.evaluate(async () => {
        (window as any).qa79Queue.release()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      })
      await expect.poll(() => page.evaluate(() => (window as any).qa79Queue.readsAfterRelease)).toBeGreaterThan(0)
      await expect(draft).toBeVisible(); await expect(draft).toHaveText(folder ? '草稿79' : 'Unsaved79.sol'); await expect(draft).toBeFocused()
      await draft.press('Escape'); await expect(draft).toHaveCount(0)
      const prefix = nested ? 'contracts/' : ''
      for (const file of ['First79.sol', 'Second79.sol']) await expect(page.locator(`[data-id="treeViewLitreeViewItem${prefix + file}"]`)).toBeVisible()
      const evidence = await page.evaluate(nested => {
        const w = window as any; const workspace = (document.querySelector('#workspacesSelect') as HTMLSelectElement).value
        return { readsAfterRelease: w.qa79Queue.readsAfterRelease, children: w.remixFileSystem.readdirSync('/.workspaces/' + workspace + (nested ? '/contracts' : '')) }
      }, nested)
      expect(evidence.children).not.toContain(folder ? '草稿79' : 'Unsaved79.sol')
      await info.attach('fresh-queued-directory-read', { body: JSON.stringify(evidence), contentType: 'application/json' })
    })
  }
}
