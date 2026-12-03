/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

var fs = require('fs')
var Module = require('module')
var path = require('path')
var test = require('tape')

var root = path.join(__dirname, '..', '..', '..')
var sanitizerPath = path.join(root, 'apps/remix-ide/src/lib/remixBleach.js')

function loadSanitizer (purifier) {
  var source = fs.readFileSync(sanitizerPath, 'utf8')
    .replace("import DOMPurify from 'dompurify'", 'const DOMPurify = global.__remixBleachTestPurifier')
    .replace("import * as he from 'he'", "const he = require('he')")
  var sanitizerModule = new Module(sanitizerPath, module)
  sanitizerModule.filename = sanitizerPath
  sanitizerModule.paths = Module._nodeModulePaths(path.dirname(sanitizerPath))
  global.__remixBleachTestPurifier = purifier
  try {
    sanitizerModule._compile(source, sanitizerPath)
  } finally {
    delete global.__remixBleachTestPurifier
  }
  return sanitizerModule.exports
}

test('debugger HTML sanitizer uses an explicit DOMPurify policy without regex parsing', function (t) {
  var captured
  var sanitizer = loadSanitizer({
    sanitize: function (html, config) {
      captured = { html: html, config: config }
      return html
    }
  })
  var hostileHtml = '<a href="javascript:alert(1)" onclick="alert(1)">message</a>'
  var output = sanitizer.sanitize(hostileHtml)

  t.equal(output, hostileHtml, 'returns the output from the DOM sanitizer')
  t.equal(captured.config.ALLOWED_TAGS.join(','), 'a,b,p,em,strong', 'keeps only the documented default tag allowlist')
  t.equal(captured.config.ALLOWED_ATTR.join(','), 'href', 'does not permit event handlers or arbitrary attributes')
  t.equal(captured.config.ALLOW_DATA_ATTR, false, 'does not retain data attributes')
  t.ok(captured.config.FORBID_TAGS.includes('script'), 'always blocks executable script tags')
  t.notOk(/matcher\s*:\s*\/|\.replace\(tag\.full/.test(fs.readFileSync(sanitizerPath, 'utf8')), 'does not use the vulnerable regex tag parser')
  t.throws(function () { sanitizer.sanitize('', { mode: 'unknown' }) }, /Unknown sanitization mode/, 'rejects unsupported modes')
  t.end()
})
