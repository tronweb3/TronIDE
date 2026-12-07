import { test, expect, Page } from '@playwright/test'
import { fork, ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gotoHome, getEditorText, blockCompilerSources, ensureSidePanel, createFile, readSavedFile } from './helpers'

test.use({ video: 'off' })
for (const scenario of ['different root', 'identical different root', 'same root changed file', 'same root unchanged', 'same root unchanged twice', 'same root immediate typing', 'clean different root', 'clean same root unchanged', 'clean same root changed file', 'clean same root deleted file', 'clean same root browser new', 'clean same root browser open', 'clean same root browser new twice', 'clean same root browser open twice']) {
  test('QA210 real reconnect preserves directory and draft ownership: ' + scenario, async ({ page, context, baseURL }, info) => {
    test.setTimeout(90000)
    await context.grantPermissions(['local-network-access'], { origin: new URL(baseURL!).origin })
    const browserCollision = scenario.includes('browser ')
    const browserText = scenario.includes('browser new') ? '' : 'browser workspace original\n'
    const dirty = !scenario.startsWith('clean')
    const sameRoot = scenario.includes('same root')
    const locale = scenario === 'identical different root' || scenario === 'clean same root browser new' ? 'zh-CN' : scenario === 'same root changed file' || scenario === 'clean same root browser open' ? 'zh-TW' : 'en'
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-qa210-reconnect-')))
    const folders = ['source', 'destination'].map(name => path.join(root, name))
    const source = 'source directory original\n'
    const destination = scenario === 'identical different root' ? source : 'destination directory original\n'
    for (const [index, folder] of folders.entries()) {
      fs.mkdirSync(folder)
      fs.writeFileSync(path.join(folder, 'OWNED-QA210.txt'), 'Isolated QA210 reconnect fixture\n')
      fs.writeFileSync(path.join(folder, 'README.md'), index ? destination : source)
    }
    fs.writeFileSync(info.outputPath('owned-fixture.json'), JSON.stringify({ root, folders }))
    const frames: any[] = []
    const lifecycle: any[] = []
    const logs = new WeakMap<ChildProcess, { stdout: string, stderr: string, identity?: any }>()
    page.on('websocket', socket => {
      socket.on('framesent', frame => frames.push({ direction: 'sent', payload: String(frame.payload) }))
      socket.on('framereceived', frame => frames.push({ direction: 'received', payload: String(frame.payload) }))
    })
    let child: ChildProcess | undefined
    let daemonPort = 0
    async function start (folder: string) {
      child = fork(path.resolve('scripts/qa-remixd-owned-fixture.cjs'), [folder, new URL(baseURL!).origin, String(daemonPort)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
      const log = { stdout: '', stderr: '', identity: undefined as any }; logs.set(child, log)
      child.stdout?.on('data', bytes => { log.stdout += bytes })
      child.stderr?.on('data', bytes => { log.stderr += bytes })
      daemonPort = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Owned fixture failed to listen')), 15000)
      child!.once('exit', code => { clearTimeout(timer); reject(new Error('Owned fixture exited: ' + code)) })
      child!.once('message', (message: any) => { clearTimeout(timer); log.identity = message; message.port && message.realCli === true ? resolve(message.port) : reject(new Error(message.error || 'The fixture did not run the real CLI')) })
      })
    }
    async function stop () {
      if (!child || child.exitCode !== null) return
      const owned = child
      const log = logs.get(owned)!
      const outcome = await new Promise<{ code: number | null, signal: string | null }>(resolve => {
        owned.once('close', (code, signal) => resolve({ code, signal })); owned.kill('SIGTERM')
      })
      lifecycle.push({ identity: log.identity, outcome, drainReported: /Stopping: draining accepted file saves/.test(log.stdout) })
      child = undefined
      expect(outcome).toEqual({ code: 0, signal: null })
      expect(log.stdout).toContain('Stopping: draining accepted file saves')
    }
    async function connect (page: Page) {
      await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtonremixd"]')
      await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
      await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
    }
    async function dismissDisconnectWarnings () {
      for (let i = 0; i < 3; i++) {
        const ok = page.locator('[data-id="modalDialogContainer"] #modal-footer-ok')
        if (await ok.isVisible()) await ok.click()
        await page.waitForTimeout(100)
      }
    }
    try {
      await start(folders[0])
      await page.route('http://127.0.0.1:65520/**', async route => {
        const response = await route.fetch({ url: route.request().url().replace(':65520', ':' + daemonPort) })
        await route.fulfill({ response })
      })
      await page.addInitScript(port => {
        const Native = window.WebSocket
        window.WebSocket = class extends Native {
          constructor (url: string | URL, protocols?: string | string[]) { super(String(url).replace('ws://127.0.0.1:65520', 'ws://127.0.0.1:' + port), protocols) }
          send (data: any) {
            // Deterministic unsaved-draft precondition: withhold only write
            // requests BEFORE daemon acceptance. Never replay these old packets.
            if ((window as any).__qa210BlockWrites && typeof data === 'string') {
              try {
                const frame = JSON.parse(data)
                if (['request', 'call'].includes(frame.action) && ['set', 'setIfUnchanged'].includes(frame.key)) {
                  ;((window as any).__qa210HeldWrites ||= []).push(frame)
                  return
                }
              } catch (_) {}
            }
            return super.send(data)
          }
        }
      }, daemonPort)
      await blockCompilerSources(page)
      await gotoHome(page)
      if (scenario.includes('browser open')) {
        await ensureSidePanel(page, 'filePanel', '[data-id="fileExplorerNewFilecreateNewFile"]')
        await page.locator('[data-id="fileExplorerFileUpload"]').setInputFiles({ name: 'README.md', mimeType: 'text/plain', buffer: Buffer.from(browserText) })
        await expect.poll(() => readSavedFile(page, 'README.md')).toBe(browserText)
      }
      await connect(page)
      await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ', { timeout: 30000 })
      await page.locator('#icon-panel div[plugin="filePanel"]').click()
      await page.locator('[data-path="README.md"]').click()
      await expect.poll(() => getEditorText(page)).toBe(source)
      const draft = dirty ? source + 'unsaved source draft\n' : source
      if (locale !== 'en') await page.locator('#headerInterfaceLanguage').selectOption(locale)
      await page.evaluate(({ text, dirty }) => {
        ;(window as any).__qa210BlockWrites = dirty; (window as any).__qa210HeldWrites = []
        ;(document.getElementById('input') as any).editor.session.setValue(text)
      }, { text: draft, dirty })
      if (dirty) await expect.poll(() => page.evaluate(text => ((window as any).__qa210HeldWrites || []).some((frame: any) => frame.payload?.some((arg: any) => arg?.content === text)), draft)).toBe(true)
      if (!dirty && sameRoot) await page.waitForTimeout(7000) // QA's clean-tab precondition: allow initial autosave to settle.
      await stop()
      await page.evaluate(() => { (window as any).__qa210BlockWrites = false })
      expect(fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8')).toBe(source)
      const changed = scenario.endsWith('changed file')
      const deleted = scenario === 'clean same root deleted file'
      const newSource = changed ? 'external replacement after disconnect\n' : source
      if (changed) fs.writeFileSync(path.join(folders[0], 'README.md'), newSource)
      if (deleted) fs.unlinkSync(path.join(folders[0], 'README.md'))
      if (browserCollision) {
        await dismissDisconnectWarnings()
        await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue('default_workspace')
        await ensureSidePanel(page, 'filePanel', '[data-id="fileExplorerNewFilecreateNewFile"]')
        if (scenario.includes('browser new')) await createFile(page, 'README.md')
        else await page.locator('[data-path="README.md"]').click()
        await expect.poll(() => getEditorText(page)).toBe(browserText)
      }
      await start(folders[sameRoot ? 0 : 1])
      // Two native warnings may be queued: lost connection and failed workspace
      // navigation. Dismiss only acknowledgement dialogs, never a save/overwrite.
      await dismissDisconnectWarnings()
      if (scenario === 'same root immediate typing') {
        // Start real Ace input from the confirmation click, without waiting for
        // workspace readiness or reopening the tab (both hide the regression).
        await page.evaluate(() => {
          document.addEventListener('click', function start (event) {
            if (!(event.target as Element).closest('#modal-footer-ok')) return
            document.removeEventListener('click', start, true)
            const started = performance.now(); let count = 0
            const timer = setInterval(() => {
              const editor = (document.getElementById('input') as any).editor
              editor.navigateFileEnd(); editor.insert(`typing-${++count}\n`)
              if (count === 20) { clearInterval(timer); (window as any).qa210Typing = { count, elapsed: performance.now() - started, text: editor.getValue() } }
            }, 200)
          }, true)
        })
      }
      await connect(page)
      if (scenario === 'same root immediate typing') {
        await expect.poll(() => page.evaluate(() => (window as any).qa210Typing?.count)).toBe(20)
        const typed = await page.evaluate(() => (window as any).qa210Typing)
        expect(typed.text).toBe(draft + Array.from({ length: 20 }, (_, i) => `typing-${i + 1}\n`).join(''))
        await expect.poll(() => fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(typed.text)
        const final = typed.text + 'later edit after recovery\n'
        await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), final)
        await expect.poll(() => fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(final)
        await ensureSidePanel(page, 'filePanel', '[data-path="README.md"]'); await page.locator('[data-path="README.md"]').click()
        await expect.poll(() => getEditorText(page)).toBe(final)
        expect(fs.readFileSync(path.join(folders[1], 'README.md'), 'utf8')).toBe(destination)
        await info.attach('typing-readback', { body: JSON.stringify(typed), contentType: 'application/json' })
        return
      }
      // Exercise the actual deferred save window, not just the Connect click.
      if (!browserCollision) await page.waitForTimeout(3000)
      if (browserCollision) {
        await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ')
        const guidance = locale === 'zh-CN' ? '请从文件树打开文件后编辑' : locale === 'zh-TW' ? '請從檔案樹開啟檔案後編輯' : 'Open a file from the file tree to edit'
        await expect(page.locator('[data-shared="tooltipPopup"]').filter({ hasText: guidance }).first()).toBeVisible()
        await expect.poll(() => page.evaluate(() => (document.getElementById('input') as any).editor.getReadOnly())).toBe(true)
        await page.locator('#input .ace_text-input').focus(); await page.keyboard.type('must-not-be-unsaved-orphan')
        await expect.poll(() => getEditorText(page)).toBe('')
        await page.waitForTimeout(3000)
        await page.waitForTimeout(7000) // include the full automatic save window, before any edit
        expect(fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8')).toBe(source)
        if (scenario.endsWith('twice')) {
          await stop(); await start(folders[0]); await dismissDisconnectWarnings(); await connect(page)
          await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ')
          await page.waitForTimeout(7000)
          expect(fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8')).toBe(source)
        }
        await ensureSidePanel(page, 'filePanel', '[data-path="README.md"]')
        await page.locator('[data-path="README.md"]').click()
        await expect.poll(() => getEditorText(page)).toBe(source)
        const fresh = source + 'explicit local edit after reopen\n'
        await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), fresh)
        await expect.poll(() => fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(fresh)
        await page.locator('[data-id="workspacesSelect"]').selectOption('default_workspace')
        await expect.poll(() => readSavedFile(page, 'README.md')).toBe(browserText)
        return
      }
      if (!dirty && sameRoot) {
        await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ')
        await expect(page.getByRole('toolbar', { name: 'Open editor tabs' }).getByRole('button', { name: 'README.md', exact: true })).toHaveCount(0)
        await ensureSidePanel(page, 'filePanel', '[data-path="OWNED-QA210.txt"]')
        if (deleted) {
          await expect(page.locator('[data-path="README.md"]')).toHaveCount(0)
          await page.locator('[data-path="OWNED-QA210.txt"]').click()
          await expect(page.getByRole('toolbar', { name: 'Open editor tabs' }).getByRole('button', { name: 'OWNED-QA210.txt', exact: true })).toHaveAttribute('aria-pressed', 'true')
          await expect.poll(() => getEditorText(page)).toBe('Isolated QA210 reconnect fixture\n')
          const fresh = 'Isolated QA210 reconnect fixture\nfresh edit after deleted tab\n'
          await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), fresh)
          await expect.poll(() => fs.readFileSync(path.join(folders[0], 'OWNED-QA210.txt'), 'utf8'), { timeout: 10000 }).toBe(fresh)
          expect(fs.existsSync(path.join(folders[0], 'README.md'))).toBe(false)
        } else {
          await page.locator('[data-path="README.md"]').click()
          await expect(page.getByRole('toolbar', { name: 'Open editor tabs' }).getByRole('button', { name: 'README.md', exact: true })).toHaveAttribute('aria-pressed', 'true')
          await expect.poll(() => getEditorText(page)).toBe(newSource)
          const fresh = newSource + 'fresh edit from current disk\n'
          await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), fresh)
          await expect.poll(() => fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(fresh)
        }
        expect(fs.readFileSync(path.join(folders[1], 'README.md'), 'utf8')).toBe(destination)
        await info.attach('clean-tab-disk-readback', { body: JSON.stringify({ scenario, deleted: !fs.existsSync(path.join(folders[0], 'README.md')), content: deleted ? null : fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8') }), contentType: 'application/json' })
        return
      }
      if (scenario.startsWith('same root unchanged') || !dirty) {
        await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ')
        if (dirty) expect(fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8')).toBe(draft)
        // A recovered draft stays visible. Reopening it before typing repairs
        // currentFile and would hide a broken reconnect/autosave lifecycle.
        if (!dirty) {
          await page.locator('#icon-panel div[plugin="filePanel"]').click()
          await page.locator('[data-path="README.md"]').click()
        }
        await expect.poll(() => getEditorText(page)).toBe(dirty ? draft : destination)
        const updated = (dirty ? draft : destination) + 'fresh edit after reconnect\n'
        await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), updated)
        await expect.poll(() => fs.readFileSync(path.join(folders[sameRoot ? 0 : 1], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(updated)
        if (dirty) await page.locator('#icon-panel div[plugin="filePanel"]').click()
        await page.locator('[data-path="README.md"]').click()
        await expect.poll(() => getEditorText(page)).toBe(updated)
        if (scenario.endsWith('twice')) {
          const secondDraft = updated + 'second unsaved draft\n'
          await page.evaluate(text => {
            ;(window as any).__qa210BlockWrites = true; (window as any).__qa210HeldWrites = []
            ;(document.getElementById('input') as any).editor.session.setValue(text)
          }, secondDraft)
          await expect.poll(() => page.evaluate(text => ((window as any).__qa210HeldWrites || []).some((frame: any) => frame.payload?.some((arg: any) => arg?.content === text)), secondDraft)).toBe(true)
          await stop(); await page.evaluate(() => { (window as any).__qa210BlockWrites = false }); expect(fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8')).toBe(updated)
          await start(folders[0]); await dismissDisconnectWarnings(); await connect(page)
          await expect.poll(() => fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(secondDraft)
          const final = secondDraft + 'continued after second recovery\n'
          await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), final)
          await expect.poll(() => fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8'), { timeout: 10000 }).toBe(final)
          await ensureSidePanel(page, 'filePanel', '[data-path="README.md"]')
          await page.locator('[data-path="README.md"]').click()
          await expect.poll(() => getEditorText(page)).toBe(final)
        }
        expect(fs.readFileSync(path.join(folders[sameRoot ? 1 : 0], 'README.md'), 'utf8')).toBe(sameRoot ? destination : source)
      } else {
        expect(fs.readFileSync(path.join(folders[1], 'README.md'), 'utf8')).toBe(destination)
        expect(fs.readFileSync(path.join(folders[0], 'README.md'), 'utf8')).toBe(newSource)
        expect(await getEditorText(page)).toBe(draft)
        await expect(page.locator('[data-id="modalDialogContainer"]')).toContainText(locale === 'zh-CN' ? '草稿已保留' : locale === 'zh-TW' ? '草稿已保留' : 'Copy your unsaved edits')
      }
    } finally {
      await stop()
      fs.writeFileSync(info.outputPath('synthetic-rpc-frames.json'), JSON.stringify(frames, null, 2))
      await info.attach('real-cli-lifecycle', { body: JSON.stringify(lifecycle), contentType: 'application/json' })
    }
  })
}
