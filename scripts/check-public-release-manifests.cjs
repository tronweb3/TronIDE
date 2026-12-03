#!/usr/bin/env node
'use strict'
const path = require('node:path')
const { verifyPublicTree, verifyStagedPublicTree } = require('./release-notes-manifest.cjs')
try {
  const [mode, suppliedRoot, ...extra] = process.argv.slice(2)
  if (!['--source', '--public-tree', '--staged'].includes(mode) || extra.length) throw new Error('Expected --source, --public-tree or --staged, with an optional root')
  const root = path.resolve(suppliedRoot || path.join(__dirname, '..'))
  const count = mode === '--staged' ? verifyStagedPublicTree(root) : verifyPublicTree(root, mode === '--public-tree')
  console.log(`Public release manifests verified: ${count} (${mode.slice(2)}).`)
} catch (error) {
  console.error('Public release manifest verification failed: ' + error.message)
  process.exitCode = 1
}
