const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.dirname(require.resolve('nightwatch/package.json'))] }))
const dom = new JSDOM('<html><body></body></html>', { url: 'https://qa.invalid/' })
global.window = dom.window; global.document = dom.window.document; Object.defineProperty(global, 'navigator', { configurable: true, writable: true, value: dom.window.navigator })
const { html: yo, i18nText } = require('../../../libs/remix-ui/i18n/dom')
const { setLocale } = require('../../../libs/remix-ui/i18n')
const workspaceBundleError = require('../src/app/ui/landing-page/workspace-bundle-error')
const filename = require.resolve('../src/app/ui/landing-page/landing-page.js')
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
const expressions = []
const visit = node => {
  if (ts.isConditionalExpression(node) && node.condition.getText(source) === 'missing.length' && node.getText(source).includes('workspaceBundleError')) expressions.push(node.getText(source))
  ts.forEachChild(node, visit)
}
visit(source)
assert.equal(expressions.length, 1, 'execute the actual production missing-list expression, not a copied renderer')
const render = missing => vm.runInNewContext('(' + expressions[0] + ')', { missing, yo, i18nText, workspaceBundleError })
const messages = ['Source files excluded by the current privacy policy.', 'Rebuild artifacts and re-export optional components for the filtered sources.']

test('QA250 #87 an empty missing list omits the section', () => {
  setLocale('en')
  assert.equal(render([]), '')
})
for (const count of [1, 2]) {
  test(`QA250 #87 ${count} missing messages render as ordered text, not DOM object names`, () => {
    setLocale('en')
    const node = render(messages.slice(0, count))
    assert.doesNotMatch(node.textContent, /\[object Text\]/)
    for (const message of messages.slice(0, count)) assert.ok(node.textContent.includes(message))
    if (count === 2) assert.ok(node.textContent.indexOf(messages[0]) < node.textContent.indexOf(messages[1]))
  })
}
test('QA250 #87 the same missing-list nodes update through all supported interface languages', () => {
  setLocale('en')
  const node = render(messages)
  const expected = {
    'zh-CN': ['已按当前隐私规则排除部分源文件。', '请基于导入后的源文件重新构建产物并导出可选组件。'],
    'zh-TW': ['已依目前隱私規則排除部分原始檔。', '請依匯入後的原始檔重新建置產物並匯出選用元件。'],
    en: messages
  }
  for (const [locale, values] of Object.entries(expected)) {
    setLocale(locale)
    for (const value of values) assert.ok(node.textContent.includes(value), locale + ': ' + node.textContent)
    assert.doesNotMatch(node.textContent, /\[object Text\]/)
  }
})
test('QA250 #87 unknown missing metadata stays literal text rather than HTML', () => {
  setLocale('en')
  const message = 'Missing <em>artifact</em> for {path}'
  const node = render([message])
  assert.ok(node.textContent.includes(message))
  assert.equal(node.querySelector('em'), null)
})
