'use strict'
// Compile the regression file without executing its test payloads. This catches
// wrong callback arity and result-union accesses before runtime test discovery.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const filename = path.join(root, 'libs/remix-lib/test/txFormat.ts')
require('ts-node').create({ project: path.join(root, 'libs/remix-lib/tsconfig.json') }).compile(fs.readFileSync(filename, 'utf8'), filename)
console.log('PASS: txFormat.ts test types')
