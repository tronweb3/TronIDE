#!/usr/bin/env node

'use strict'

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

function walkLeafModules (modules, inheritedChunks = [], output = []) {
  for (const module of modules || []) {
    const chunks = Array.isArray(module.chunks) && module.chunks.length ? module.chunks : inheritedChunks
    if (Array.isArray(module.modules) && module.modules.length) {
      walkLeafModules(module.modules, chunks, output)
    } else {
      output.push({ ...module, chunks })
    }
  }
  return output
}

function groupForModule (name) {
  const normalized = String(name || '').replace(/\\/g, '/')
  const nodeModules = [...normalized.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/g)]
  if (nodeModules.length) return nodeModules[nodeModules.length - 1][1]
  const workspaceLibrary = normalized.match(/\/(libs\/[^/]+)/)
  if (workspaceLibrary) return workspaceLibrary[1]
  const appModule = normalized.match(/\/(apps\/remix-ide\/src\/(?:app\/[^/]+|[^/]+))/)
  if (appModule) return appModule[1]
  return '(other)'
}

function assetMetric (artifactRoot, assetName) {
  const filePath = path.join(artifactRoot, assetName)
  if (!fs.existsSync(filePath)) return { name: assetName, missing: true }
  const source = fs.readFileSync(filePath)
  const brotliPath = `${filePath}.br`
  return {
    name: assetName,
    rawBytes: source.byteLength,
    gzipBytes: zlib.gzipSync(source, { level: 9 }).byteLength,
    brotliBytes: fs.existsSync(brotliPath) ? fs.statSync(brotliPath).size : null
  }
}

function scriptAssetsFromHtml (artifactRoot, htmlName) {
  const filePath = path.join(artifactRoot, htmlName)
  if (!fs.existsSync(filePath)) return []
  const html = fs.readFileSync(filePath, 'utf8')
  return [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)]
    .map((match) => match[1].split(/[?#]/, 1)[0].replace(/^\.\//, '').replace(/^\//, ''))
    .filter((source) => source && !/^(?:[a-z]+:)?\/\//i.test(source))
}

function sumMetrics (assets) {
  return assets.reduce((total, asset) => {
    if (asset.missing) return total
    total.rawBytes += asset.rawBytes
    total.gzipBytes += asset.gzipBytes
    if (asset.brotliBytes !== null) total.brotliBytes += asset.brotliBytes
    else total.brotliComplete = false
    return total
  }, { rawBytes: 0, gzipBytes: 0, brotliBytes: 0, brotliComplete: true })
}

function createReport (artifactRoot, stats) {
  const chunks = stats.chunks || []
  const leafModules = walkLeafModules(chunks.flatMap((chunk) =>
    (chunk.modules || []).map((module) => ({ ...module, chunks: module.chunks || [chunk.id] }))
  ))
  const entrypoints = {}

  for (const [name, entrypoint] of Object.entries(stats.entrypoints || {})) {
    const assetNames = [...new Set((entrypoint.assets || []).map((asset) => typeof asset === 'string' ? asset : asset.name).filter((asset) => /\.js$/.test(asset)))]
    const assets = assetNames.map((asset) => assetMetric(artifactRoot, asset))
    const chunkIds = new Set((entrypoint.chunks || []).map(String))
    const groups = new Map()
    for (const module of leafModules) {
      if (!(module.chunks || []).some((chunk) => chunkIds.has(String(chunk)))) continue
      const group = groupForModule(module.name || module.identifier)
      groups.set(group, (groups.get(group) || 0) + Number(module.size || 0))
    }
    entrypoints[name] = {
      assets,
      total: sumMetrics(assets),
      topModuleGroups: [...groups.entries()]
        .map(([group, sourceBytes]) => ({ group, sourceBytes }))
        .sort((left, right) => right.sourceBytes - left.sourceBytes)
        .slice(0, 20)
    }
  }

  const pages = {}
  for (const htmlName of ['index.html', 'release-notes.html']) {
    const assetNames = scriptAssetsFromHtml(artifactRoot, htmlName)
    const assets = assetNames.map((asset) => assetMetric(artifactRoot, asset))
    pages[htmlName] = { assets, total: sumMetrics(assets) }
  }

  return { artifactRoot, hash: stats.hash || null, entrypoints, pages }
}

function formatBytes (bytes) {
  if (bytes === null || bytes === undefined) return 'missing'
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
}

function printReport (report) {
  console.log(`Production bundle report: ${report.artifactRoot}`)
  for (const [page, data] of Object.entries(report.pages)) {
    console.log(`\n${page}: raw ${formatBytes(data.total.rawBytes)}, gzip ${formatBytes(data.total.gzipBytes)}, br ${data.total.brotliComplete ? formatBytes(data.total.brotliBytes) : 'incomplete'}`)
    for (const asset of data.assets) {
      console.log(`  ${asset.name}: raw ${formatBytes(asset.rawBytes)}, gzip ${formatBytes(asset.gzipBytes)}, br ${formatBytes(asset.brotliBytes)}`)
    }
  }
  for (const [entrypoint, data] of Object.entries(report.entrypoints)) {
    console.log(`\n${entrypoint} top source groups:`)
    for (const group of data.topModuleGroups) console.log(`  ${formatBytes(group.sourceBytes).padStart(10)}  ${group.group}`)
  }
}

if (require.main === module) {
  const positionalArguments = process.argv.slice(2).filter((argument) => !argument.startsWith('--'))
  const artifactRoot = path.resolve(positionalArguments[0] || 'build/apps/remix-ide')
  const statsPath = path.resolve(positionalArguments[1] || path.join(artifactRoot, 'stats.json'))
  if (!fs.existsSync(statsPath)) {
    console.error(`Webpack stats are missing: ${statsPath}`)
    console.error('Run the analyze:prod-bundle script so Nx builds with --statsJson first.')
    process.exit(1)
  }
  const report = createReport(artifactRoot, JSON.parse(fs.readFileSync(statsPath, 'utf8')))
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
  else printReport(report)
  // stats.json contains absolute loader/workspace paths and must never be
  // mistaken for a deployable asset after an analysis run. The package script
  // opts into cleanup; direct invocations keep the file for external tooling.
  if (process.argv.includes('--cleanup-stats')) fs.unlinkSync(statsPath)
}

module.exports = { assetMetric, createReport, groupForModule, scriptAssetsFromHtml, walkLeafModules }
