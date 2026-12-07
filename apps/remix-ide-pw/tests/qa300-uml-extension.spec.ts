// UML-N01 public producer/consumer regression: real builtin compilation,
// parser, Mermaid and downloaded SVG; no private plugin calls or render mocks.
import { test, expect, Page, TestInfo } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { dismissWelcomeModal, ensureSidePanel, createFile, getEditorText, saveCurrentFile, activateUml } from './helpers'

const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract CaseProbe { uint256 public value; function setValue(uint256 next) external { value = next; } }\n'
const id = (name: string) => `[data-id="${name}"]`

async function prepare (page: Page) {
  await page.addInitScript(() => {
    const w = window as any
    w.__qaUmlCompiler = { loads: [], versions: [], outputs: [] }
    const watched = new WeakSet<Worker>()
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (...args: any[]) {
      if (!watched.has(this)) {
        watched.add(this)
        this.addEventListener('message', event => {
          const data = event.data
          if (data?.cmd === 'versionLoaded') w.__qaUmlCompiler.versions.push(data.data)
          if (data?.cmd === 'compiled') {
            const output = typeof data.data === 'string' ? JSON.parse(data.data) : data.data
            w.__qaUmlCompiler.outputs.push({ contracts: Object.fromEntries(Object.entries(output.contracts || {}).map(([file, contracts]) => [file, Object.keys(contracts as any)])), errors: output.errors || [], error: output.error || null })
          }
        })
      }
      if (args[0]?.cmd === 'loadVersion') w.__qaUmlCompiler.loads.push(args[0].data)
      return post.apply(this, args as any)
    }
  })
  // Only remote compiler catalogs are isolated; the bundled compiler is real.
  await page.route(/binaries\.soliditylang\.org|tronprotocol\.github\.io/, route => route.abort())
  await page.goto('/#version=builtin', { waitUntil: 'domcontentloaded' })
  await dismissWelcomeModal(page)
  await page.locator(id('landingWorkspaceStatus')).waitFor({ state: 'attached', timeout: 30000 })
  await ensureSidePanel(page, 'solidity', id('compilerContainerCompileBtn'))
  await expect(page.locator('#versionSelector')).toHaveValue('builtin', { timeout: 45000 })
  // Deliberately no helper redispatch/retry if compiler loading fails.
  await expect.poll(() => page.evaluate(() => (window as any).__qaUmlCompiler.versions.length), { timeout: 60000 }).toBeGreaterThan(0)
  if (await page.locator('#autoCompile').isChecked()) await page.locator('label[for="autoCompile"]').click()
}

async function createSource (page: Page, filename: string) {
  await createFile(page, filename)
  const active = await page.locator('remix-tab[active]').evaluateAll((tabs, name) => tabs.map(tab => tab.id).find(value => value.endsWith(String(name))) || '', filename)
  const workspace = await page.locator('#workspacesSelect').inputValue()
  expect(active.startsWith(workspace + '/')).toBe(true)
  const path = active.slice(workspace.length + 1)
  const editor = page.locator('#input textarea')
  await editor.focus()
  await editor.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')
  await page.keyboard.insertText(source)
  await expect.poll(() => getEditorText(page)).toBe(source)
  await saveCurrentFile(page, path, source)
  return path
}

async function compileFile (page: Page, path: string) {
  await ensureSidePanel(page, 'solidity', id('compilerContainerCompileBtn'))
  const button = page.locator(id('compilerContainerCompileBtn'))
  await expect(button).toBeEnabled({ timeout: 45000 })
  await expect(button).toContainText(path.split('/').pop()!)
  const before = await page.evaluate(() => (window as any).__qaUmlCompiler.outputs.length)
  await button.click()
  // A label left over from the .sol control is insufficient: require new real
  // compiler output for the exact upper/mixed-case source path.
  await expect.poll(() => page.evaluate(({ path, before }) => (window as any).__qaUmlCompiler.outputs.slice(before).some((output: any) => output.contracts[path]?.includes('CaseProbe') && !output.error && !output.errors.some((error: any) => error.severity === 'error')), { path, before }), { timeout: 45000 }).toBe(true)
  await expect(page.locator(id('compiledContracts'))).toContainText('CaseProbe')
}

async function consumeDiagram (page: Page, info: TestInfo, path: string, label: string) {
  await activateUml(page)
  await page.locator(id('umlGenerate')).click()
  await expect(page.locator(id('umlStatus'))).toHaveText('Diagram for ' + path, { timeout: 45000 })
  const svg = page.locator(id('umlDiagram') + ' svg').first()
  await expect(svg).toBeAttached()
  expect(await svg.textContent()).toContain('CaseProbe')
  expect(await svg.textContent()).toContain('setValue')
  expect(await page.locator(id('umlMermaidText')).inputValue()).toContain('class CaseProbe')
  const pending = page.waitForEvent('download')
  await page.locator(id('umlDownloadSvg')).click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('CaseProbe.svg')
  const saved = info.outputPath(label + '.svg')
  await download.saveAs(saved)
  const content = readFileSync(saved, 'utf8')
  expect(content).toContain('<svg')
  expect(content).toContain('http://www.w3.org/2000/svg')
  expect(content).toContain('CaseProbe')
  expect(content).toContain('setValue')
  expect(content).not.toMatch(/<script|<foreignObject/i)
  await page.screenshot({ path: info.outputPath(label + '.png') })
  return { path, status: await page.locator(id('umlStatus')).innerText(), download: download.suggestedFilename(), bytes: Buffer.byteLength(content) }
}

for (const extension of ['SOL', 'SoL']) {
  test(`UML-N01: .${extension} compiles and downloads the same diagram as .sol; .txt stays rejected`, { tag: '@gate' }, async ({ page }, info) => {
    test.setTimeout(180000)
    const observed: any = { extension, pageErrors: [], resources: [], preparation: 'public keyboard/create/compile/generate/download; real builtin; remote catalogs isolated; no harness retry' }
    page.on('pageerror', error => observed.pageErrors.push(String(error)))
    page.on('response', response => {
      if (response.request().resourceType() === 'script') observed.resources.push({ url: response.url(), status: response.status() })
    })
    observed.beforeVersion = await (await page.request.get('/ver.txt')).text()
    try {
      await prepare(page)
      const control = await createSource(page, 'CaseProbe.sol')
      await compileFile(page, control)
      observed.lowercase = await consumeDiagram(page, info, control, 'lowercase-control')
      const target = await createSource(page, 'CaseProbe.' + extension)
      await compileFile(page, target)
      observed.target = await consumeDiagram(page, info, target, 'case-insensitive-result')

      // Valid Solidity text in .txt must still clear any prior diagram, not
      // enter the parser or leak the previous file's Download action.
      const nonSolidity = await createSource(page, 'CaseProbe.txt')
      await ensureSidePanel(page, 'solidity', id('compilerContainerCompileBtn'))
      await expect(page.locator(id('compilerContainerCompileBtn'))).toBeDisabled()
      await ensureSidePanel(page, 'solidityUml', id('solidityUmlPanel'))
      await page.locator(id('umlGenerate')).click()
      await expect(page.locator(id('umlStatus'))).toHaveText('Open a .sol file, then click Generate.')
      await expect(page.locator(id('umlDiagram') + ' svg')).toHaveCount(0)
      await expect(page.locator(id('umlDownloadSvg'))).toHaveCount(0)
      await expect(page.locator(id('umlMermaidText'))).toHaveCount(0)
      observed.nonSolidity = { path: nonSolidity, status: await page.locator(id('umlStatus')).innerText(), downloads: 0, diagrams: 0 }
      await page.screenshot({ path: info.outputPath('non-solidity-rejected.png') })
      expect(observed.pageErrors).toEqual([])
    } finally {
      observed.afterVersion = await (await page.request.get('/ver.txt')).text()
      observed.compiler = await page.evaluate(() => (window as any).__qaUmlCompiler)
      writeFileSync(info.outputPath('observed.json'), JSON.stringify(observed, null, 2))
    }
  })
}
