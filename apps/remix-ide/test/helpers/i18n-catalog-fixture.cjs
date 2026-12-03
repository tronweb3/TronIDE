/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const fs = require('node:fs'); const path = require('node:path'); const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '../../../..'); const ts = require('typescript')
const cache = new Map()
// Read static registration inputs only. Never execute product modules, and
// reject unsupported expressions instead of silently omitting a lazy catalog.
function parse (file) {
  if (cache.has(file)) return cache.get(file)
  const source = fs.readFileSync(file, 'utf8'); const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JSX); const bindings = new Map(); const calls = []; let output
  function visit (n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isSourceFile(n.parent?.parent?.parent))bindings.set(n.name.text, n.initializer)
    if (ts.isImportDeclaration(n) && n.importClause?.name)bindings.set(n.importClause.name.text, { jsonImport: n.moduleSpecifier.text })
    if (ts.isCallExpression(n) && (/(?:^|\.)registerMessages$/.test(n.expression.getText(ast))))calls.push(n.arguments[0])
    if (ts.isBinaryExpression(n) && n.left.getText(ast) === 'module.exports')output = n.right
    ts.forEachChild(n, visit)
  }
  visit(ast)
  function imported (spec) { const target = path.resolve(path.dirname(file), spec); if (!target.startsWith(root + path.sep)) throw Error('outside root'); if (target.endsWith('.json')) return JSON.parse(fs.readFileSync(target)); return parse(target).exported() }
  function value (n, chain = []) {
    if (n?.jsonImport) return imported(n.jsonImport)
    if (!n) throw Error('missing node ' + file)
    if (ts.isStringLiteralLike(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text
    if (ts.isParenthesizedExpression(n)) return value(n.expression, chain)
    if (ts.isIdentifier(n)) { if (chain.includes(n.text)) throw Error('cycle ' + n.text); return value(bindings.get(n.text), chain.concat(n.text)) }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return value(n.left, chain) + value(n.right, chain)
    if (ts.isCallExpression(n) && n.expression.getText(ast) === 'require' && ts.isStringLiteral(n.arguments[0])) return imported(n.arguments[0].text)
    if (ts.isObjectLiteralExpression(n)) {
      const o = Object.create(null); for (const prop of n.properties) {
        if (ts.isSpreadAssignment(prop)) { Object.assign(o, value(prop.expression, chain)); continue }
        if (ts.isShorthandPropertyAssignment(prop)) { o[prop.name.text] = value(prop.name, chain); continue }
        if (!ts.isPropertyAssignment(prop)) throw Error('non-static property')
        const key = ts.isComputedPropertyName(prop.name) ? value(prop.name.expression, chain) : prop.name.text
        o[key] = value(prop.initializer, chain)
      } return o
    }
    throw Error('unsupported ' + ts.SyntaxKind[n.kind] + ' ' + n.getText(ast).slice(0, 100) + ' in ' + file)
  }
  const result = { catalogs: () => calls.map(n => value(n)), exported: () => value(output) }; cache.set(file, result); return result
}
function scanCatalogs () {
  cache.clear()
  const files = execFileSync('git', ['grep', '-l', 'registerMessages', '--', 'libs', 'apps/remix-ide/src'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(f => /\.(?:js|cjs|ts|tsx)$/.test(f) && !f.includes('/test/'))
  const entries = []; const unsupported = []
  for (const f of files) { try { for (const catalog of parse(path.join(root, f)).catalogs())entries.push({ file: f, catalog }) } catch (e) { unsupported.push({ file: f, error: e.message }) } }
  const conflicts = []; const seen = new Map(); let count = 0
  for (const { file, catalog } of entries) {
    for (const locale of ['zh-CN', 'zh-TW']) {
      for (const [key, text] of Object.entries(catalog[locale] || {})) {
        count++; const id = locale + '\0' + key; const prev = seen.get(id); if (prev && prev.text !== text)conflicts.push({ locale, key, previous: prev, file, text }); seen.set(id, { file, text })
      }
    }
  }
  const out = { files: files.length, registrations: entries.length, translations: count, unique: seen.size, unsupported, conflicts }
  return { ...out, sources: entries.map(entry => entry.file), entries }
}
module.exports = { scanCatalogs }
