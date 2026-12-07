import { test, expect, Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import { gotoHome, blockCompilerSources, ensureSidePanel, ensureFilePanel, createFile, getEditorText, readSavedFile } from './helpers'

const openGit = (page: Page) => ensureSidePanel(page, 'gitPanel', '[data-id="gitPanel"]')

async function editFile (page: Page, content: string) {
  await page.locator('#input').click({ position: { x: 90, y: 65 } })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await page.keyboard.insertText(content)
  await expect.poll(() => getEditorText(page)).toBe(content)
  await expect.poll(() => readSavedFile(page, 'pending.txt'), { timeout: 15_000 }).toBe(content)
}

async function gitSnapshot (page: Page, workspaces: string[]) {
  return page.evaluate((names) => {
    const filesystem = (window as any).remixFileSystem
    const result: any = {
      selected: (document.querySelector('#workspacesSelect') as HTMLSelectElement)?.value,
      status: document.querySelector('[data-id="gitStatus"]')?.textContent || '',
      draft: (document.querySelector('[data-id="gitCommitMessage"]') as HTMLTextAreaElement)?.value || '',
      history: [...document.querySelectorAll('[data-id="gitLogEntry"]')].map(e => e.textContent),
      workspaces: {}
    }
    for (const name of names) {
      const dir = `.workspaces/${name}`
      const head = filesystem.readFileSync(`${dir}/.git/HEAD`, 'utf8')
      const ref = head.trim().replace(/^ref: /, '')
      const oid = filesystem.readFileSync(`${dir}/.git/${ref}`, 'utf8').trim()
      const object = filesystem.readFileSync(`${dir}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`).toString('base64')
      result.workspaces[name] = { head, ref, oid, object, file: filesystem.readFileSync(`${dir}/pending.txt`, 'utf8') }
    }
    return result
  }, workspaces)
}

async function stage (page: Page) {
  await openGit(page)
  const init = page.locator('[data-id="gitInit"]')
  if (await init.isVisible()) await init.click()
  await page.locator('[data-id="gitStageAll"]').click()
  await expect(page.locator('[data-id="gitUnstageFile"]').first()).toBeVisible()
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
}

async function commit (page: Page, message: string) {
  await stage(page)
  await page.locator('[data-id="gitCommitMessage"]').fill(message)
  await page.locator('[data-id="gitCommit"]').click()
  await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText(message)
  await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled()
  await expect(page.locator('[data-id="gitStatus"]')).toContainText(`Committed: ${message}`)
  await expect(page.locator('[data-id="gitCommitMessage"]')).toHaveValue('')
}

async function switchWorkspace (page: Page, name: string) {
  await ensureFilePanel(page)
  await page.locator('#workspacesSelect').selectOption(name)
  await expect(page.locator('#workspacesSelect')).toHaveValue(name)
  await openGit(page)
}

for (const switchWhilePending of [true, false]) {
  test(`QA100-I13: delayed local commit ${switchWhilePending ? 'cannot report success in workspace B' : 'keeps success in its own workspace'}`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(150_000)
    const observations: any = { phases: [] }
    try {
      await blockCompilerSources(page)
      // Synthetic author is only a prerequisite, not an identity/auth test.
      await page.addInitScript(() => localStorage.setItem('tronide.git.author', JSON.stringify({ name: 'QA100 Pending Local', email: 'qa100-pending@example.invalid' })))
      await gotoHome(page)
      const a = await page.locator('#workspacesSelect').inputValue()
      const b = 'qa100-pending-B'
      await createFile(page, 'pending.txt')
      await editFile(page, 'A initial\n')
      await commit(page, 'QA100 A base')

      await ensureFilePanel(page)
      await page.locator('[data-id="workspaceCreate"]').click()
      await page.locator('input[data-id="modalDialogCustomPromptTextCreate"]').fill(b)
      await page.locator('select[data-id="modalDialogCustomSelectTemplate"]').selectOption('empty')
      await page.locator('[data-id="workspacesModalDialog-modal-footer-ok-react"]').click()
      await expect(page.locator('#workspacesSelect')).toHaveValue(b)
      await createFile(page, 'pending.txt')
      await editFile(page, 'B initial\n')
      await commit(page, 'QA100 B base')
      const baseline = await gitSnapshot(page, [a, b])
      observations.phases.push({ phase: 'normal actual A/B baseline commits', ...baseline })

      await switchWorkspace(page, a)
      await ensureFilePanel(page)
      await page.locator('[data-id="treeViewLitreeViewItempending.txt"]').click()
      await editFile(page, 'A updated while B remains independent\n')
      await stage(page)
      // Hold the actual filesystem ref write, not a fake commit RPC/result.
      // Git objects are really produced; the held original write is released.
      await page.evaluate(({ workspace, ref }) => {
        const w = window as any
        const filesystem = w.remixFileSystem
        const original = filesystem.writeFile
        const state: any = w.__qaGitDelay = { held: false, released: false }
        filesystem.writeFile = function (...args: any[]) {
          if (!state.held && String(args[0]).endsWith(`.workspaces/${workspace}/.git/${ref}`)) {
            state.held = true
            state.release = () => {
              if (state.released) return
              state.released = true
              filesystem.writeFile = original
              return original.apply(this, args)
            }
            return
          }
          return original.apply(this, args)
        }
      }, { workspace: a, ref: baseline.workspaces[a].ref })
      await page.locator('[data-id="gitCommitMessage"]').fill('QA100 A delayed commit')
      await page.locator('[data-id="gitCommit"]').click()
      await expect.poll(() => page.evaluate(() => Boolean((window as any).__qaGitDelay?.held))).toBe(true)
      expect((await gitSnapshot(page, [a, b])).workspaces[a].oid).toBe(baseline.workspaces[a].oid)

      if (switchWhilePending) {
        await switchWorkspace(page, b)
        await expect.poll(() => readSavedFile(page, 'pending.txt')).toBe('B initial\n')
        await expect.poll(() => getEditorText(page)).toBe('B initial\n')
        // Git refresh is queued behind the provider's in-flight commit; the
        // public workspace/editor has changed, but no B draft is yet reachable.
      }
      observations.phases.push({ phase: 'before real ref write release', ...await gitSnapshot(page, [a, b]) })
      await page.evaluate(() => (window as any).__qaGitDelay.release())
      await expect(page.locator('[data-id="gitCommit"]')).toBeEnabled({ timeout: 20_000 })
      await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText(switchWhilePending ? 'QA100 B base' : 'QA100 A delayed commit')
      const late = await gitSnapshot(page, [a, b])
      observations.phases.push({ phase: 'actual late completion', ...late })
      if (switchWhilePending) expect(late.status).not.toContain('QA100 A delayed commit')
      else expect(late.status).toContain('Committed: QA100 A delayed commit')
      expect(late.draft).toBe('')
      expect(late.workspaces[b].oid).toBe(baseline.workspaces[b].oid)
      expect(late.workspaces[b].file).toBe('B initial\n')
      expect(late.workspaces[a].oid).not.toBe(baseline.workspaces[a].oid)
      expect(inflateSync(Buffer.from(late.workspaces[a].object, 'base64')).toString('utf8')).toContain('QA100 A delayed commit')

      if (switchWhilePending) await switchWorkspace(page, a)
      await expect(page.locator('[data-id="gitLogEntry"]').first()).toContainText('QA100 A delayed commit')
      await page.locator('[data-id="gitLogEntry"]').first().click()
      await expect(page.locator('[data-id="gitCommitOid"]')).toHaveText(late.workspaces[a].oid)
      await page.locator('#modal-footer-ok').click()
      await switchWorkspace(page, b)
      await ensureFilePanel(page)
      await page.locator('[data-id="treeViewLitreeViewItempending.txt"]').click()
      await editFile(page, 'B recovery\n')
      await commit(page, 'QA100 B recovered commit')
      const recovered = await gitSnapshot(page, [a, b])
      expect(recovered.workspaces[a].oid).toBe(late.workspaces[a].oid)
      expect(recovered.workspaces[b].oid).not.toBe(baseline.workspaces[b].oid)
      observations.phases.push({ phase: 'normal B commit recovery', ...recovered })
    } finally {
      observations.identity = await page.evaluate(async () => ({ version: await (await fetch('/ver.txt', { cache: 'no-store' })).text(), scripts: [...document.scripts].map(s => s.src).filter(s => /main\.js|runtime\.js/.test(s)) })).catch(() => null)
      await fs.writeFile(info.outputPath('observations.json'), JSON.stringify(observations, null, 2))
    }
  })
}
