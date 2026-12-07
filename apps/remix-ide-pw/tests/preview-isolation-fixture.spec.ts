import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

test('modified workspace preview cannot reach IDE storage or escape its sandbox', { tag: '@gate' }, async ({ page, context }) => {
  await page.route('https://preview-fixture.invalid/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><button id="open">Open</button>' }))
  await page.goto('https://preview-fixture.invalid/')
  const source = readFileSync(resolve(__dirname, '../../remix-ide/src/app/udapp/dapp-preview-window.js'), 'utf8')
  await page.addScriptTag({ content: `{ const module = { exports: {} }; ${source}; window.preview = module.exports; }` })
  const requests: string[] = []
  await context.route('https://untrusted-preview.invalid/**', route => { requests.push(route.request().url()); return route.abort() })
  await page.evaluate(() => {
    sessionStorage.setItem('secret', 'synthetic-session-marker')
    localStorage.setItem('secret', 'synthetic-local-marker')
    document.querySelector('#open')!.addEventListener('click', () => (window as any).preview.openDappPreviewWindow(window, async () => ({ files: { 'preview.html': `<!doctype html><body><button id="ui">UI works</button><script>
      const results = { opener: window.opener === null };
      for (const [name, operation] of Object.entries({ parent: () => parent.document, local: () => localStorage.getItem('secret'), session: () => sessionStorage.getItem('secret'), indexeddb: () => indexedDB.open('tronide-workspaces-v1') })) {
        try { operation(); results[name] = 'accessible'; } catch (e) { results[name] = e.name; }
      }
      fetch('https://untrusted-preview.invalid/collect').then(() => results.network = 'allowed', () => results.network = 'blocked').finally(() => {
        document.body.dataset.result = JSON.stringify(results);
      });
      document.querySelector('#ui').onclick = () => document.querySelector('#ui').textContent = 'Clicked';
      </script><iframe title="nested" sandbox="allow-scripts" srcdoc="<button>Nested UI works</button>"></iframe></body>` } })))
  })
  const opened = page.waitForEvent('popup')
  await page.locator('#open').click()
  const popup = await opened
  const boundary = popup.frameLocator('iframe[title="TronIDE preview boundary"]')
  await expect(boundary.locator('body')).toHaveAttribute('data-result', /network/)
  expect(JSON.parse(await boundary.locator('body').getAttribute('data-result') || '{}')).toEqual({ opener: true, parent: 'SecurityError', local: 'SecurityError', session: 'SecurityError', indexeddb: 'SecurityError', network: 'blocked' })
  await boundary.locator('#ui').click()
  await expect(boundary.locator('#ui')).toHaveText('Clicked')
  await expect(boundary.frameLocator('iframe[title="nested"]').getByRole('button')).toHaveText('Nested UI works')
  expect(await popup.evaluate(() => ({ opener: window.opener, inheritedSecret: sessionStorage.getItem('secret') }))).toEqual({ opener: null, inheritedSecret: null })
  expect(await page.evaluate(() => [sessionStorage.getItem('secret'), localStorage.getItem('secret')])).toEqual(['synthetic-session-marker', 'synthetic-local-marker'])
  expect(requests).toEqual([])
})
