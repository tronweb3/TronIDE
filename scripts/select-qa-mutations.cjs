/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { execFileSync } = require('node:child_process')
const { posix: path } = require('node:path')

function selectChanged (cases, files) {
  const targets = new Set(cases.map(c => c.file))
  const implementationDirectories = new Set(cases.map(c => path.dirname(c.file)))
  const suites = new Set(cases.map(c => c.test))
  const touchedSuites = new Set()
  const touchedDirectories = new Set()
  for (const file of files) {
    if (/^(?:scripts\/|\.gitlab-ci(?:-base)?\.yml$)/.test(file) || /\/(?:fixtures|test-helpers)\//.test(file) ||
        /(?:^|\/)(?:package\.json|pnpm-(?:lock|workspace)\.yaml|project\.json|tsconfig[^/]*\.json)$/.test(file)) {
      return { cases, reason: 'shared tooling or manifest changed' }
    }
    const directory = path.dirname(file)
    const knownTarget = targets.has(file) || (/\/src\/.+\.(?:[cm]?[jt]sx?)$/.test(file) && implementationDirectories.has(directory))
    if (knownTarget) touchedDirectories.add(directory)
    if (suites.has(file)) touchedSuites.add(file)
    else if (!knownTarget && !/^(?:docs\/.*\.md|README(?:\.[\w-]+)?\.md)$/i.test(file)) {
      return { cases, reason: 'change outside the mutation catalogue' }
    }
  }
  // Cover neighboring implementations and every mutation in the test suites
  // that exercise them, including suites shared across module boundaries.
  for (const item of cases) {
    if (touchedDirectories.has(path.dirname(item.file))) touchedSuites.add(item.test)
  }
  return { cases: cases.filter(c => touchedSuites.has(c.test)), reason: 'changes since the deployed test build' }
}

function selectForBuild (cases, base, root) {
  if (!/^(?:[0-9a-f]{8}|[0-9a-f]{40})$/.test(base || '')) return { cases, reason: 'full run' }
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    const commit = git(['rev-parse', '--verify', base + '^{commit}']).trim()
    if (!commit.startsWith(base)) return { cases, reason: 'unverified deployment commit' }
    // A staging-only commit can be on a sibling branch. Compare the actual
    // trees in both directions so removals and rollbacks count as changes.
    git(['merge-base', 'HEAD', commit])
    const files = git(['diff', '--name-only', '--no-renames', '-z', commit, 'HEAD', '--']).split('\0').filter(Boolean)
    return selectChanged(cases, files)
  } catch {
    return { cases, reason: 'deployed revision or diff unavailable' }
  }
}

module.exports = { selectChanged, selectForBuild }
