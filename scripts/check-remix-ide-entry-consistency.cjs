#!/usr/bin/env node

const fs = require('fs')
const path = require('path')

const root = process.cwd()
const projectPath = path.join(root, 'apps/remix-ide/project.json')
const webpackPath = path.join(root, 'apps/remix-ide/webpack.config.js')

const normalizeEntry = (entryPath) => {
  if (!entryPath || typeof entryPath !== 'string') return ''
  const withoutRelativePrefix = entryPath.replace(/^\.\//, '')
  const withAppPrefix = withoutRelativePrefix.startsWith('apps/remix-ide/')
    ? withoutRelativePrefix
    : path.posix.join('apps/remix-ide', withoutRelativePrefix)
  return withAppPrefix.replace(/\\/g, '/')
}

const project = JSON.parse(fs.readFileSync(projectPath, 'utf8'))
const webpackConfig = fs.readFileSync(webpackPath, 'utf8')

const nxMain = normalizeEntry(project?.targets?.build?.options?.main)
const additionalEntries = project?.targets?.build?.options?.additionalEntryPoints || []
const preservesNxEntries = /\bentry\s*:\s*nxWebpackConfig\.entry\b/.test(webpackConfig)
const webpackEntryMatch = webpackConfig.match(/entry\s*:\s*['"]([^'"]+)['"]/) || webpackConfig.match(/entry\s*=\s*['"]([^'"]+)['"]/)

if (!nxMain) {
  console.error('Cannot find targets.build.options.main in apps/remix-ide/project.json')
  process.exit(1)
}

if (preservesNxEntries) {
  const names = new Set()
  for (const entry of additionalEntries) {
    const entryName = typeof entry?.entryName === 'string' ? entry.entryName.trim() : ''
    const entryPath = normalizeEntry(entry?.entryPath)
    if (!entryName || !entryPath) {
      console.error('Every targets.build.options.additionalEntryPoints item must declare entryName and entryPath')
      process.exit(1)
    }
    if (names.has(entryName)) {
      console.error(`Duplicate additional entry name: ${entryName}`)
      process.exit(1)
    }
    if (!fs.existsSync(path.join(root, entryPath))) {
      console.error(`Additional entry does not exist: ${entryPath}`)
      process.exit(1)
    }
    names.add(entryName)
  }

  console.log(`Remix IDE entry check passed: ${nxMain} (${additionalEntries.length} additional entr${additionalEntries.length === 1 ? 'y' : 'ies'} preserved)`)
  process.exit(0)
}

if (!webpackEntryMatch) {
  console.error('Cannot find a literal entry or preserved Nx entries in apps/remix-ide/webpack.config.js')
  process.exit(1)
}

if (additionalEntries.length) {
  console.error('A literal webpack entry would discard targets.build.options.additionalEntryPoints; preserve nxWebpackConfig.entry instead')
  process.exit(1)
}

const webpackEntry = normalizeEntry(webpackEntryMatch[1])

if (nxMain !== webpackEntry) {
  const message = [
    'Remix IDE entry mismatch detected:',
    `  apps/remix-ide/project.json targets.build.options.main: ${nxMain}`,
    `  apps/remix-ide/webpack.config.js entry:              ${webpackEntry}`,
    'Use one canonical entry in both files; release builds no longer allow entry mismatch exceptions.'
  ].join('\n')

  console.error(message)
  process.exit(1)
}

console.log(`Remix IDE entry check passed: ${nxMain}`)
