/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const crypto = require('crypto')
const root = 'assets/zk-teaching/groth16/'
class TeachingAssetsPlugin {
  apply (compiler) {
    compiler.hooks.thisCompilation.tap('TeachingAssetsPlugin', compilation => {
      // These are downloadable sources, not application bundles. Minification
      // would invalidate the signed-off manifest and change the teaching kit.
      compilation.hooks.processAssets.tap({ name: 'TeachingAssetsPlugin', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE - 1 }, () => {
        for (const asset of compilation.getAssets()) {
          if (asset.name.startsWith(root)) compilation.updateAsset(asset.name, asset.source, { ...asset.info, minimized: true })
        }
      })
      compilation.hooks.processAssets.tap({ name: 'TeachingAssetsPlugin', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT }, () => {
        const manifest = compilation.getAsset(root + 'tronide-groth16-package.json')
        if (!manifest) throw new Error('Groth16 teaching manifest is missing from the build.')
        for (const file of JSON.parse(manifest.source.source().toString()).files) {
          const asset = compilation.getAsset(root + file.path)
          const bytes = asset && Buffer.from(asset.source.source())
          if (!bytes || bytes.length !== file.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
            throw new Error('Groth16 teaching asset integrity mismatch: ' + file.path)
          }
        }
      })
    })
  }
}
module.exports = TeachingAssetsPlugin
