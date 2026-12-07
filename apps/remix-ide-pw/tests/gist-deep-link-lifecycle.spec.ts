/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import { gotoHome, blockCompilerSources } from './helpers'
for (const cold of [true, false]) {
  test(`Gist navigation cold=${cold} coalesces compiler hash changes until durable import @gate`, async ({ page }, info) => {
    await blockCompilerSources(page)
    const gist = 'ab'.repeat(16); const requests: string[] = []; const errors: string[] = []
    page.on('console', message => { if (message.type() === 'error' && /workspace change|hashParamsReload/.test(message.text())) errors.push(message.text()) })
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve })
    await page.route('https://api.github.com/gists/' + gist, async route => {
      requests.push(route.request().url())
      await held
      await route.fulfill({ json: { files: { 'Pending.txt': { content: 'durable remote', truncated: false } } } })
    })
    if (cold) await page.goto('/#gist=' + gist)
    else { await gotoHome(page); await page.goto('/#gist=' + gist) }
    await expect.poll(() => requests.length).toBe(1)
    await page.evaluate(() => { location.hash += '&optimize=true' })
    await page.waitForTimeout(150)
    expect(requests.length).toBe(1)
    release()
    const saved = () => page.evaluate(path => { const fs = (window as any).remixFileSystem; return fs?.existsSync(path) ? fs.readFileSync(path, 'utf8') : null }, '/.workspaces/gist-sample/gist-' + gist + '/Pending.txt')
    await expect.poll(saved).toBe('durable remote')
    expect(requests.length).toBe(1); expect(errors).toEqual([])
    await page.evaluate(() => (window as any).tronideWorkspaceStorage.whenIdle())
    await info.attach('navigation-evidence', { body: JSON.stringify({ requests, errors, saved: await saved() }), contentType: 'application/json' })
  })
}
