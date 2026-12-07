import { test, expect, Page } from '@playwright/test'
import { spawn, ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { createHash } from 'node:crypto'
import { gotoHome, getEditorText, blockCompilerSources, ensureSidePanel } from './helpers'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

test.use({ video: 'off' })
for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
  test(`QA274 real local editor ${signal} during staged save preserves bytes and explicitly reconnects @gate`, async ({ page, context, baseURL }, info) => {
    test.setTimeout(90000)
    const origin = new URL(baseURL!).origin
    await context.grantPermissions(['local-network-access'], { origin })
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-qa274-editor-')))
    fs.writeFileSync(path.join(root, 'OWNED-QA274'), 'QA274 isolated signal test')
    const file = path.join(root, 'README.md'); const original = 'QA274 original editor source\n'
    const replacement = '// QA274 new editor source\n' + 'x'.repeat(4 * 1024 * 1024)
    fs.writeFileSync(file, original)
    const packaged = process.env.TRONIDE_QA274_HELPER_PACKAGE
    const helper = packaged || path.resolve('build/libs/remixd')
    if (packaged) {
      const manifest = JSON.parse(fs.readFileSync(path.join(helper, 'package.json'), 'utf8'))
      expect(manifest.name).toBe('@tronide/remixd'); expect(manifest.tronideBuild).toBe(process.env.TRONIDE_QA274_HELPER_SHA)
    }
    let child: ChildProcess | undefined; let log = ''
    async function start (held: boolean) {
      for (const port of [65520, 65523]) {
        const server = net.createServer()
        await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      }
      log = ''
      child = spawn(process.env.TRONIDE_QA274_NODE || process.execPath, [...(held ? ['--require', path.resolve('scripts/qa274-owned-stop-hook.cjs')] : []), path.join(helper, 'src/bin/remixd.js'), '-s', root, '-u', origin], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(packaged ? {} : { NODE_PATH: path.resolve('libs/remixd/node_modules') }), QA274_OWNED_ROOT: root, QA274_PHASE: 'partial-stage', QA274_MIN_WRITE_BYTES: String(4 * 1024 * 1024) }
      })
      child.stdout!.on('data', chunk => { log += String(chunk) }); child.stderr!.on('data', chunk => { log += String(chunk) })
      await expect.poll(() => log, { timeout: 15000 }).toContain('remixd is listening on 127.0.0.1:65520')
      expect(child.exitCode).toBeNull()
    }
    async function stop (requested: NodeJS.Signals) {
      const owned = child
      if (!owned || owned.exitCode !== null || owned.signalCode !== null) return
      const exited = new Promise<void>(resolve => owned.once('exit', () => resolve()))
      owned.kill(requested)
      if (requested === 'SIGTERM') fs.writeFileSync(path.join(root, 'release'), 'release')
      await exited; child = undefined
    }
    async function connect (page: Page) {
      await ensureSidePanel(page, 'pluginManager', '[data-id="pluginManagerComponentActivateButtonremixd"]')
      await page.locator('[data-id="pluginManagerComponentActivateButtonremixd"]').click()
      await page.locator('[data-id="modalDialogContainer"] #modal-footer-ok').click()
      await expect(page.locator('[data-id="workspacesSelect"]')).toHaveValue(' - connect to localhost - ', { timeout: 30000 })
    }
    try {
      await start(true); await blockCompilerSources(page); await gotoHome(page); await connect(page)
      await ensureSidePanel(page, 'filePanel', '[data-path="README.md"]'); await page.locator('[data-path="README.md"]').click()
      await expect.poll(() => getEditorText(page)).toBe(original)
      await page.evaluate(text => (document.getElementById('input') as any).editor.session.setValue(text), replacement)
      await expect.poll(() => fs.existsSync(path.join(root, 'checkpoint.json')), { timeout: 15000 }).toBe(true)
      const checkpoint = JSON.parse(fs.readFileSync(path.join(root, 'checkpoint.json'), 'utf8'))
      expect(checkpoint.pid).toBe(child!.pid); expect(checkpoint.phase).toBe('partial-stage')
      expect(fs.readFileSync(file, 'utf8')).toBe(original)
      await stop(signal)
      expect(digest(fs.readFileSync(file, 'utf8'))).toBe(digest(signal === 'SIGKILL' ? original : replacement))
      await expect.poll(async () => digest(await getEditorText(page))).toBe(digest(replacement))
      await start(false)
      for (let index = 0; index < 3; index++) {
        const ok = page.locator('[data-id="modalDialogContainer"] #modal-footer-ok')
        if (await ok.isVisible()) await ok.click()
        await page.waitForTimeout(100)
      }
      await connect(page)
      await expect.poll(() => digest(fs.readFileSync(file, 'utf8')), { timeout: 10000 }).toBe(digest(replacement))
      if (signal === 'SIGTERM') {
        // A fully acknowledged save is a clean session. Reconnect retires
        // clean tabs by design; dirty SIGKILL recovery must remain automatic.
        await ensureSidePanel(page, 'filePanel', '[data-path="README.md"]')
        await page.locator('[data-path="README.md"]').click()
      }
      await expect.poll(async () => digest(await getEditorText(page))).toBe(digest(replacement))
      await info.attach('atomic-save-evidence', { body: JSON.stringify({ signal, root, checkpoint, bytes: Buffer.byteLength(replacement), helper, sourceSha: process.env.TRONIDE_QA274_HELPER_SHA || 'local uncommitted compiled helper', log }), contentType: 'application/json' })
    } finally { await stop('SIGKILL') }
  })
}
