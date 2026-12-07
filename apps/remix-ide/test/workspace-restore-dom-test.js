'use strict'

// The required core job intentionally has no browser/DOM dependencies.
// This source-DOM regression belongs to the frontend-integrity job, which
// installs the full pinned workspace (including Nightwatch's JSDOM).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const file = filename => ({ filename, directory: false })

test('QA221 the restore UI records skipped Finder entries and restores only source content in each locale', async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
  const folder = path.join(__dirname, '../src/assets/plugins/restorebackupzip')
  const catalogs = JSON.parse(fs.readFileSync(path.join(folder, 'locales.json'), 'utf8'))
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    const dom = new JSDOM(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'), { runScripts: 'outside-only' })
    try {
      dom.window.TronIDERestoreI18n = {
        t: (message, values = {}) => ((catalogs[locale] || {})[message] || message).replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key]) : match),
        subscribe: () => {}
      }
      dom.window.eval(fs.readFileSync(path.join(folder, 'restore-app.js'), 'utf8'))
      const source = file('Finder/.workspaces/源工作区/a.txt')
      const metadata = file('Finder/__MACOSX/._a.txt')
      const writes = []
      const read = []
      let current
      const client = {
        call: async (plugin, method, ...args) => {
          if (method === 'getWorkspaces') return []
          if (method === 'createWorkspace') { current = args[0]; return }
          if (method === 'captureWorkspaceMutationContext') return { workspace: current, generation: 1 }
          if (method === 'writeFile') { writes.push(args); return }
          throw new Error('Unexpected plugin call: ' + method)
        }
      }
      dom.window.TronIDEBackupRestore.start({ client, readEntries: async () => [source, metadata], readContent: async entry => { read.push(entry); return 'exact source bytes 中文\n' } })
      const input = dom.window.document.getElementById('file-input')
      Object.defineProperty(input, 'files', { value: [{ name: 'Finder.zip' }] })
      await input.onchange()
      const button = dom.window.document.querySelector('#file-list button')
      assert.ok(button, 'recognized workspace offered in ' + locale)
      const expected = { en: 'Skipped Finder metadata: Finder/__MACOSX/._a.txt', 'zh-CN': '已跳过 Finder 元数据：Finder/__MACOSX/._a.txt', 'zh-TW': '已略過 Finder 中繼資料：Finder/__MACOSX/._a.txt' }[locale]
      assert.ok(dom.window.document.getElementById('log-entry').textContent.includes(expected))
      await button.onclick()
      assert.equal(current, '源工作区')
      assert.deepEqual(read, [source], 'metadata never reaches payload reader')
      assert.equal(writes.length, 1)
      assert.equal(writes[0][0], 'a.txt')
      assert.equal(writes[0][1], 'exact source bytes 中文\n')
      assert.equal(writes[0][2].workspace, '源工作区')
      assert.ok(dom.window.document.getElementById('log-entry').textContent.includes(expected), 'skip log remains after restore')
    } finally { dom.window.close() }
  }
})
