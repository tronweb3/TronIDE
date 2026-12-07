/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
const { build } = require(require.resolve('esbuild', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))

const root = path.resolve(__dirname, '../../..')
let bundle: string
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')

test.beforeAll(async () => {
  const custom = ts.createSourceFile('custom.js', read('apps/remix-ide/src/app/ui/modal-dialog-custom.js'), ts.ScriptTarget.Latest, true)
  const assignment = custom.statements.find(node => ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression) && node.expression.left.getText(custom) === 'module.exports') as ts.ExpressionStatement
  const properties = ((assignment.expression as ts.BinaryExpression).right as ts.ObjectLiteralExpression).properties
  const alert = properties.find(node => node.name?.getText(custom) === 'alert') as ts.PropertyAssignment
  const debuggerSource = ts.createSourceFile('debugger.js', read('apps/remix-ide/src/app/tabs/debugger-tab.js'), ts.ScriptTarget.Latest, true)
  const debuggerClass = debuggerSource.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'DebuggerTab') as ts.ClassDeclaration
  const showMessage = debuggerClass.members.find(node => node.name?.getText(debuggerSource) === 'showMessage')!
  // Bundle actual sanitizer/modal/i18n modules and the actual entry methods.
  // Extracting the methods avoids booting unrelated compiler, VM and account
  // services; no sanitization, HTML parsing or modal behavior is mocked.
  const result = await build({
    stdin: {
      contents: `
        import * as remixBleach from './apps/remix-ide/src/lib/remixBleach.js'
        import { decode } from 'he'
        import modal from './apps/remix-ide/src/app/ui/modaldialog.js'
        import { html as yo, i18nText } from './libs/remix-ui/i18n/dom.js'
        import { isUiMessage, setLocale } from './libs/remix-ui/i18n/runtime.js'
        const modalDialogCustom = { alert: ${alert.initializer.getText(custom)} }
        const debuggerEntry = { ${showMessage.getText(debuggerSource)} }
        window.bleachFixture = { sanitizer: remixBleach, showMessage: debuggerEntry.showMessage, setLocale }
      `,
      resolveDir: root
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    define: { global: 'globalThis' },
    write: false,
    plugins: [{
      name: 'existing-mixed-module',
      setup (builder) {
        builder.onLoad({ filter: /[/\\]remixBleach\.js$/ }, args => ({
          contents: ts.transpileModule(fs.readFileSync(args.path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText,
          loader: 'js',
          resolveDir: path.dirname(args.path)
        }))
      }
    }]
  })
  bundle = result.outputFiles[0].text
})

test.beforeEach(async ({ page }) => {
  // An isolated browser document keeps these tests independent of app startup,
  // wallets and external network services while retaining native DOM behavior.
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent('<!doctype html><html><body><textarea id="editor">source</textarea><div id="output"></div></body></html>')
  await page.addScriptTag({ content: bundle })
  expect(errors, 'browser fixture must initialize without script errors').toEqual([])
  expect(await page.evaluate(() => typeof (window as any).bleachFixture)).toBe('object')
})

test('@gate debugger sanitizer removes executable URLs and event attributes in a real browser', async ({ page }) => {
  for (const href of ['javascript:window.bleachExecuted=1', 'java&#x73;cript:window.bleachExecuted=1', 'java&#x09;script:window.bleachExecuted=1', 'data:text/html,<script>window.bleachExecuted=1</script>']) {
    await page.evaluate(href => {
      document.querySelector('#output')!.innerHTML = (window as any).bleachFixture.sanitizer.sanitize('<a href="' + href + '" onclick="window.bleachExecuted=2">Trace</a>')
    }, href)
    await expect(page.locator('#output a')).toHaveText('Trace')
    await expect(page.locator('#output a')).not.toHaveAttribute('href')
    await expect(page.locator('#output a')).not.toHaveAttribute('onclick')
    await page.locator('#output a').click()
    expect(await page.evaluate(() => (window as any).bleachExecuted)).toBeUndefined()
  }
})

test('@gate debugger sanitizer preserves safe formatting and keeps encoded output inert', async ({ page }) => {
  const result = await page.evaluate(() => {
    const sanitizer = (window as any).bleachFixture.sanitizer
    const host = document.querySelector('#output')!
    host.innerHTML = sanitizer.sanitize('<P><B>调试</B> <a href="https://example.com/?a=1&amp;b=2">Help</a></P>')
    const formatted = { text: host.textContent, href: host.querySelector('a')!.getAttribute('href'), bold: host.querySelector('b')!.textContent }
    host.innerHTML = sanitizer.sanitize('<b onclick="window.bleachExecuted=1">Trace</b>', { encode_entities: true })
    return { formatted, encodedText: host.textContent, encodedChildren: host.children.length }
  })
  expect(result).toEqual({ formatted: { text: '调试 Help', href: 'https://example.com/?a=1&b=2', bold: '调试' }, encodedText: '<b>Trace</b>', encodedChildren: 0 })
})

test('@gate debugger alert preserves ordinary text and keeps title/encoded markup non-executable', async ({ page }) => {
  const message = 'Execution failed: A & B; expected amount < limit; 调试失败'
  await page.evaluate(message => (window as any).bleachFixture.showMessage('<img src=x onerror=window.bleachExecuted=1>', message), message)
  await expect(page.locator('#modal-body-id')).toHaveText(message)
  await expect(page.locator('#modal-title-h6')).toHaveText('<img src=x onerror=window.bleachExecuted=1>')
  await expect(page.locator('#modal-title-h6 img')).toHaveCount(0)
  await page.locator('#modal-footer-ok').click()
  await page.evaluate(() => (window as any).bleachFixture.showMessage('Trace', '&lt;img src=x onerror=window.bleachExecuted=2&gt;'))
  await expect(page.locator('#modal-body-id')).toHaveText('<img src=x onerror=window.bleachExecuted=2>')
  await expect(page.locator('#modal-body-id img')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).bleachExecuted)).toBeUndefined()
})

test('@gate debugger alert native keyboard closes the queue and restores editor focus', async ({ page }) => {
  await page.locator('#editor').focus()
  await page.evaluate(() => {
    const api = (window as any).bleachFixture
    api.showMessage('First trace', '<b onclick="window.bleachExecuted=1">First</b>')
    api.showMessage('Second trace', 'Second plain message')
  })
  await expect(page.locator('#modal-body-id')).toHaveText('<b>First</b>')
  await expect(page.locator('#modal-footer-ok')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.locator('#modal-body-id')).toHaveText('Second plain message')
  await expect(page.locator('#modal-footer-ok')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#modal-body-id')).toHaveCount(0)
  await expect(page.locator('#editor')).toBeFocused()
  await expect(page.locator('#editor')).toHaveValue('source')
})
