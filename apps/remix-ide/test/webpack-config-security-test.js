/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0
 */

'use strict'

var test = require('tape')
var webpackConfig = require('../webpack.config')
var fs = require('node:fs')
var path = require('node:path')
var ts = require('typescript')

test('webpack config removes Nx task metadata from client environment definitions', function (t) {
  var nxDefinitions = {
    'process.env': {
      NODE_ENV: JSON.stringify('production'),
      NX_WORKSPACE_ROOT: JSON.stringify('/private/build/checkout'),
      NX_TERMINAL_OUTPUT_PATH: JSON.stringify('/private/build/cache/output'),
      NX_TASK_HASH: JSON.stringify('private-task-hash')
    }
  }
  var publicDefinitions = {
    'process.env.TRON_PUBLIC_TRONGRID_API_KEY': JSON.stringify('public-value')
  }

  webpackConfig.stripNxClientEnvironment([
    { definitions: nxDefinitions },
    { definitions: publicDefinitions }
  ])

  t.deepEqual(nxDefinitions['process.env'], {
    NODE_ENV: JSON.stringify('production')
  }, 'non-Nx values are retained while all NX_* values are removed')
  t.deepEqual(publicDefinitions, {
    'process.env.TRON_PUBLIC_TRONGRID_API_KEY': JSON.stringify('public-value')
  }, 'explicit public client definitions are not changed')
  t.end()
})

test('browser metadata projection applies only to the root manifest and retains its version', function (t) {
  var rootManifest = path.resolve(__dirname, '../../../package.json')
  var rule = webpackConfig.browserPackageMetadataRule
  var source = fs.readFileSync(rootManifest, 'utf8')
  var fullManifest = require(rootManifest)

  t.equal(rule.type, 'json', 'uses the webpack JSON parser')
  t.equal(rule.resource(rootManifest), true, 'matches the exact application manifest')
  for (var other of [rootManifest + '.backup', path.join(rootManifest, 'child.json'), path.resolve(__dirname, '../../../libs/remixd/package.json')]) {
    t.equal(rule.resource(other), false, 'does not project another resource: ' + path.relative(path.dirname(rootManifest), other))
  }
  t.deepEqual(rule.parser.parse(source), { version: fullManifest.version }, 'preserves the real application version without build-only metadata')
  t.ok(fullManifest.scripts && fullManifest.devDependencies, 'Node-side require still exposes the full manifest')
  t.end()
})

test('browser root-manifest consumers only read projected metadata', function (t) {
  var root = path.resolve(__dirname, '../../..')
  var rootManifest = path.join(root, 'package.json')
  var consumers = []
  var unexpected = []

  function inspect (filename) {
    var text = fs.readFileSync(filename, 'utf8')
    if (!text.includes('package.json')) return
    var source = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true)
    var bindings = new Map()
    function isRootManifest (node) {
      return node && ts.isStringLiteral(node) && path.resolve(path.dirname(filename), node.text) === rootManifest
    }
    function findImports (node) {
      if (ts.isImportDeclaration(node) && isRootManifest(node.moduleSpecifier)) {
        var clause = node.importClause
        var imports = clause && clause.namedBindings
        if (clause && clause.name) bindings.set(clause.name.text, clause.name)
        if (imports && ts.isNamespaceImport(imports)) bindings.set(imports.name.text, imports.name)
        if (imports && ts.isNamedImports(imports)) {
          for (var imported of imports.elements) {
            if ((imported.propertyName || imported.name).text !== 'version') unexpected.push(filename + ': non-version named import')
          }
          consumers.push(filename)
        }
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(source) === 'require' && isRootManifest(node.initializer.arguments[0])) {
        bindings.set(node.name.text, node.name)
      }
      ts.forEachChild(node, findImports)
    }
    findImports(source)
    if (!bindings.size) return
    consumers.push(filename)
    function checkReferences (node) {
      if (ts.isIdentifier(node) && bindings.has(node.text) && node !== bindings.get(node.text)) {
        var parent = node.parent
        if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node || parent.name.text !== 'version') {
          unexpected.push(path.relative(root, filename) + ': ' + parent.getText(source))
        }
      }
      ts.forEachChild(node, checkReferences)
    }
    checkReferences(source)
  }
  function visit (directory) {
    for (var entry of fs.readdirSync(directory, { withFileTypes: true })) {
      var filename = path.join(directory, entry.name)
      if (entry.isDirectory() && !['assets', 'node_modules'].includes(entry.name)) visit(filename)
      else if (entry.isFile() && /\.[jt]sx?$/.test(entry.name)) inspect(filename)
    }
  }
  visit(path.join(root, 'apps/remix-ide/src'))
  for (var library of fs.readdirSync(path.join(root, 'libs'), { withFileTypes: true })) {
    var sourceDirectory = path.join(root, 'libs', library.name, 'src')
    if (library.isDirectory() && fs.existsSync(sourceDirectory)) visit(sourceDirectory)
  }
  t.ok(consumers.length > 0, 'checks actual browser application/library consumers')
  t.deepEqual(unexpected, [], 'no consumer depends on removed fields or the whole manifest object')
  t.end()
})
