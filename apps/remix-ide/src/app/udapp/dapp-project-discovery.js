/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
async function findDappProjectDirectories (fileManager) {
  const directories = []
  const seen = new Set()
  let count = 0
  const walk = async (dir, depth = 0) => {
    if (depth > 16) throw new Error('DApp project search exceeded the folder depth limit.')
    const entries = await fileManager.readdir(dir) || {}
    for (const [key, entry] of Object.entries(entries)) {
      const path = String(entry?.path || key).replace(/^\/+/, '')
      if (/(?:^|\/)(?:\.git|node_modules|\.deps)(?:\/|$)/.test(path) || path.startsWith('.tronide/project-bundle/')) continue
      if (seen.has(path)) continue
      seen.add(path)
      if (++count > 10000) throw new Error('DApp project search exceeded the file limit.')
      if (entry?.isDirectory) await walk(path, depth + 1)
      else if (path.endsWith('/dapp-manifest.json')) directories.push(path.slice(0, -'/dapp-manifest.json'.length))
    }
  }
  await walk('/')
  return directories.sort()
}
module.exports = { findDappProjectDirectories }
