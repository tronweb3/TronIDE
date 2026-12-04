/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
// Load the actual ESM source through the existing in-memory mutation seam.
// Native require(ESM) can prelink its graph before patched fs reads observe it.
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../../..')
const cache = new Map()
const local = /(?:credential-(?:content|shell|ci|config|formats|go|package|yaml|url|bound-parameters)|aiFilePrivacy|workspace-source-export)\.js$/
function load (relative) {
  const file = path.isAbsolute(relative) ? relative : path.resolve(root, relative)
  if (cache.has(file)) return cache.get(file).exports
  const instance = new Module(file, module)
  instance.filename = file; instance.paths = Module._nodeModulePaths(path.dirname(file)); cache.set(file, instance)
  const resolve = Module.createRequire(file); const normal = instance.require.bind(instance)
  instance.require = name => {
    const resolved = resolve.resolve(name)
    return resolved.startsWith(root + path.sep) && local.test(resolved) ? load(resolved) : normal(name)
  }
  instance._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, file)
  return instance.exports
}
module.exports = { load }
