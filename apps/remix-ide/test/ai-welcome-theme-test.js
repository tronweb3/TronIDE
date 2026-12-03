/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const sass = require('sass')

test('the production Sass source preserves the shared modal header contrast fix', () => {
  const base = path.resolve(__dirname, '../../../libs/remix-code-reader/src/components/common/Modal/index')
  const css = sass.compile(base + '.scss', { sourceMap: false, style: 'expanded' }).css
  assert.equal(fs.readFileSync(base + '.css', 'utf8').trim(), css.trim(), 'the shipped CSS and production-generated CSS agree')
  const header = /\.common-modal \.ant-modal-header\s*\{([^}]*)\}/.exec(css)
  const title = /\.common-modal \.ant-modal-header \.ant-modal-title\s*\{([^}]*)\}/.exec(css)
  assert.match(header[1], /background-color:\s*var\(--ai-top-bg\)/)
  assert.match(title[1], /color:\s*var\(--ai-title\)/)
})
