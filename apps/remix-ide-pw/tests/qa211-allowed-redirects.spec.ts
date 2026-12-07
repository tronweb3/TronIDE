import { test, expect, Page } from '@playwright/test'
import { createFile, gotoHome, ensureSidePanel, setEditorText, useBuiltinCompiler } from './helpers'

const cors = { 'access-control-allow-origin': '*' }
const dependency = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; contract QaDependency { function marker() public pure returns(uint) { return 211; } }'
const paths = [
  { name: 'Gist raw', input: 'https://gist.github.com/qa/0123456789abcdef/raw/Gist.sol', request: 'https://gist.githubusercontent.com/qa/0123456789abcdef/raw/Gist.sol', destination: 'https://gist.githubusercontent.com/bthaile/0fe1cb6b2d72e87d171fbdbe8fa2adb8/raw/HelloWorld.sol', base: 'HelloWorld' },
  { name: 'GitHub raw', input: 'https://raw.githubusercontent.com/qa/old/main/Dep.sol', request: 'https://raw.githubusercontent.com/qa/old/main/Dep.sol', destination: 'https://raw.githubusercontent.com/OpenZeppelin/openzeppelin-contracts/v5.0.2/contracts/utils/Context.sol', base: 'Context' },
  { name: 'GitHub blob handler', input: 'https://github.com/qa/repo/blob/main/Dep.sol', request: 'https://raw.githubusercontent.com/qa/repo/main/Dep.sol', destination: 'https://raw.githubusercontent.com/OpenZeppelin/openzeppelin-contracts/v5.0.2/contracts/utils/Context.sol', base: 'Context' }
]
async function compile (page: Page, url: string, name = 'QaRedirect', base = 'QaDependency') {
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await createFile(page, name + '.sol')
  await setEditorText(page, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; import "${url}"; contract ${name} is ${base} {}`)
  await ensureSidePanel(page, 'solidity', '#versionSelector')
  await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
}

for (const sample of paths) {
  test('QA211 approved HTTPS 302 compiles: ' + sample.name, { tag: '@gate' }, async ({ page }, info) => {
    const responses: { url: string, status: number }[] = []
    page.on('response', response => {
      if ([sample.request, sample.destination].includes(response.url())) responses.push({ url: response.url(), status: response.status() })
    })
    await page.route(sample.request, route => route.fulfill({ status: 302, headers: { ...cors, location: sample.destination } }))
    // Playwright does not route a redirected subrequest. The final public
    // raw source is real, not a second route that would silently fall through.
    await compile(page, sample.input, 'QaRedirect', sample.base)
    await expect(page.locator('[data-id=compiledContracts]')).toContainText('QaRedirect', { timeout: 20000 })
    expect(responses).toContainEqual({ url: sample.request, status: 302 })
    expect(responses).toContainEqual({ url: sample.destination, status: 200 })
    await info.attach('browser-http-302-synthetic-first-hop-real-final-source', { body: JSON.stringify(responses), contentType: 'application/json' })
  })
}

test('QA211 redirected GitHub import rejects nonallowlisted final body', { tag: '@gate' }, async ({ page }) => {
  const sample = paths[0]
  const destination = 'https://unpkg.com/@openzeppelin/contracts@5.0.2/utils/Context.sol'
  const diagnostics: string[] = []
  page.on('console', message => diagnostics.push(message.text()))
  await page.route(sample.request, route => route.fulfill({ status: 302, headers: { ...cors, location: destination } }))
  await compile(page, sample.input)
  await expect(page.locator('#compileTabView')).toContainText('not found ' + sample.input, { timeout: 20000 })
  await expect.poll(() => diagnostics.join('\n')).toContain('Compiler redirect must resolve to an approved GitHub HTTPS host.')
  await expect(page.locator('[data-id=compiledContracts]')).toHaveCount(0)
})

test('QA211 direct allowed raw import remains compilable', { tag: '@gate' }, async ({ page }) => {
  const url = paths[0].destination
  await page.route(url, route => route.fulfill({ status: 200, headers: cors, contentType: 'text/plain', body: dependency }))
  await compile(page, url)
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('QaRedirect', { timeout: 20000 })
})

// Public, self-contained MIT-licensed Solidity example; read only, never deployed.
// This external availability probe is deliberately not a mandatory synthetic CI gate.
test('QA211 live public Gist raw URL and direct raw compile', { tag: '@manual' }, async ({ page }, info) => {
  test.skip(process.env.TRONIDE_QA211_REAL_GIST !== '1', 'Requires live public Gist access')
  test.setTimeout(120000)
  const input = 'https://gist.github.com/bthaile/0fe1cb6b2d72e87d171fbdbe8fa2adb8/raw/HelloWorld.sol'
  const responses: { url: string, status: number, location: string | null }[] = []
  page.on('response', response => {
    if (/^https:\/\/gist(?:\.github|\.githubusercontent)\.com\//.test(response.url())) responses.push({ url: response.url(), status: response.status(), location: response.headers().location || null })
  })
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await gotoHome(page)
  await createFile(page, 'QaLiveGist.sol')
  await setEditorText(page, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; import "${input}"; contract QaLiveGist is HelloWorld {}`)
  await ensureSidePanel(page, 'solidity', '#versionSelector'); await useBuiltinCompiler(page)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('QaLiveGist', { timeout: 45000 })
  // The Gist HTML host currently emits a non-CORS301. The product must use
  // its canonical raw host directly rather than depending on that response.
  expect(responses.some(response => response.url === input)).toBe(false)
  const target = responses.find(response => response.url.startsWith('https://gist.githubusercontent.com/') && response.status === 200)?.url
  expect(target).toBeTruthy()
  await setEditorText(page, `// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20; import "${target}"; contract QaLiveGistDirect is HelloWorld {}`)
  await page.locator('[data-id=compilerContainerCompileBtn]').click()
  await expect(page.locator('[data-id=compiledContracts]')).toContainText('QaLiveGistDirect', { timeout: 45000 })
  await page.screenshot({ path: info.outputPath('live-gist-compiled.png') })
  await info.attach('live-public-gist-response-chain', { body: JSON.stringify(responses), contentType: 'application/json' })
})
