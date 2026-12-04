'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://qa.invalid/' })
for (const key of ['window', 'document', 'navigator', 'Element', 'Node', 'HTMLElement']) global[key] = dom.window[key]
const DOMPurify = require('dompurify')(dom.window)
const source = '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract CaseProbe { uint256 public value; function setValue(uint256 next) external { value = next; } }'

// Execute the production plugin and parser. Only the host and Mermaid's SVG
// rendering port are fixtures; file recognition, lifecycle and downloads are not
// copied. The public Playwright regression consumes actual Mermaid SVG bytes.
function createPlugin (file) {
  const filename = path.resolve(__dirname, '../src/app/tabs/solidity-uml-tab.js')
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = Module._nodeModulePaths(path.dirname(filename))
  const normalRequire = loaded.require.bind(loaded)
  const calls = []
  const renders = []
  loaded.require = name => {
    if (name === '@remixproject/engine-web') return { ViewPlugin: class {} }
    if (name === 'dompurify') return { default: DOMPurify }
    if (name === 'mermaid') {
      return {
        default: {
          initialize: () => {},
          render: async (_, mermaid) => {
            renders.push(mermaid)
            return { svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>' + mermaid.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</text></svg>' }
          }
        }
      }
    }
    return normalRequire(name)
  }
  loaded._compile(compiled, filename)
  const plugin = new loaded.exports.SolidityUmlTab()
  plugin.call = async (name, method, ...args) => {
    calls.push({ name, method, args })
    if (name === 'fileManager' && method === 'getCurrentFile') return file
    if (name === 'fileManager' && method === 'readFile') return source
    if (name === 'theme' && method === 'currentTheme') return { name: 'light' }
    throw new Error('Unexpected host call: ' + name + '.' + method)
  }
  document.body.replaceChildren(plugin.render())
  return { plugin, calls, renders }
}

for (const extension of ['sol', 'SOL', 'SoL']) {
  test('UML accepts .' + extension + ' and downloads the extension-free SVG filename', async t => {
    const file = 'contracts/CaseProbe.' + extension
    const { plugin, calls, renders } = createPlugin(file)
    const downloads = []
    const blobs = []
    const revoked = []
    t.mock.method(URL, 'createObjectURL', blob => { blobs.push(blob); return 'blob:qa-uml-output' })
    t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url))
    t.mock.method(dom.window.HTMLAnchorElement.prototype, 'click', function () { downloads.push({ filename: this.download, href: this.href }) })

    await plugin.generate()
    assert.equal(document.querySelector('[data-id="umlStatus"]').textContent, 'Diagram for ' + file)
    assert.match(plugin.state.mermaidText, /class CaseProbe/)
    assert.match(plugin.state.mermaidText, /setValue\(uint256 next\)/)
    assert.equal(calls.filter(call => call.method === 'readFile').length, 1)
    assert.equal(renders.length, 1)
    assert.match(document.querySelector('[data-id="umlDiagram"] svg').textContent, /CaseProbe/)
    assert.equal(document.querySelector('[data-id="umlDownloadSvg"]').disabled, false)

    plugin.downloadSvg()
    assert.deepEqual(downloads, [{ filename: 'CaseProbe.svg', href: 'blob:qa-uml-output' }])
    assert.equal(blobs.length, 1)
    assert.equal(await blobs[0].text(), plugin.state.svg)
    assert.equal(blobs[0].type, 'image/svg+xml;charset=utf-8')
    assert.equal(document.querySelector('a[download]'), null)
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(revoked, ['blob:qa-uml-output'])
  })
}

test('UML still rejects a .txt file containing Solidity without exposing a stale download', async () => {
  const { plugin, calls, renders } = createPlugin('contracts/CaseProbe.txt')
  plugin.state.svg = '<svg><text>old diagram</text></svg>'
  plugin.state.mermaidText = 'classDiagram\nclass Old'
  await plugin.generate()
  assert.equal(plugin.state.status, 'Open a .sol file, then click Generate.')
  assert.equal(plugin.state.svg, '')
  assert.equal(plugin.state.mermaidText, '')
  assert.equal(plugin.state.busy, false)
  assert.equal(calls.some(call => call.method === 'readFile'), false)
  assert.equal(renders.length, 0)
  assert.equal(document.querySelector('[data-id="umlDiagram"] svg'), null)
  assert.equal(document.querySelector('[data-id="umlDownloadSvg"]'), null)
})
