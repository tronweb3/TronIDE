/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const TeachingAssetsPlugin = require('./teaching-assets-plugin');
const { composePlugins, withNx } = require('@nx/webpack');
const { withReact } = require('@nx/react');
const webpack = require('webpack');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const packageJson = require('../../package.json');
const {
  HEADER_ONLY_POLICY,
  injectMetaPolicies
} = require('./csp-policy');

const brotliCompress = promisify(zlib.brotliCompress);

// Workbench plugin profiles only need the application version. Do not ship
// build scripts and dependency manifests to the browser with that value.
// Match this file exactly: dependency package metadata and the Node-side
// require above must retain their full contents.
const rootPackageJsonPath = path.resolve(__dirname, '../../package.json');
const browserPackageMetadataRule = {
  resource: (resourcePath) => resourcePath === rootPackageJsonPath,
  type: 'json',
  parser: {
    parse: (source) => ({ version: JSON.parse(source).version })
  }
};

class DropSourceMapAssetsPlugin {
  apply (compiler) {
    compiler.hooks.thisCompilation.tap('DropSourceMapAssetsPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'DropSourceMapAssetsPlugin',
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE
        },
        (assets) => {
          Object.keys(assets)
            .filter((assetName) => assetName.endsWith('.map'))
            .forEach((assetName) => compilation.deleteAsset(assetName))
        }
      )
    })
  }
}

// Keep the two HTML entry documents readable while sourcing their policies
// from csp-policy.js. Injection happens after Nx/webpack has emitted HTML, so
// both disk builds and the in-memory development server receive real policies.
class InjectMetaCspPlugin {
  apply (compiler) {
    compiler.hooks.thisCompilation.tap('InjectMetaCspPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'InjectMetaCspPlugin',
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE
        },
        (assets) => {
          Object.keys(assets)
            .filter((assetName) => assetName.endsWith('.html'))
            .forEach((assetName) => {
              const asset = compilation.getAsset(assetName)
              const rawSource = asset.source.source()
              const source = typeof rawSource === 'string'
                ? rawSource
                : Buffer.from(rawSource).toString('utf8')
              const injected = injectMetaPolicies(source)
              if (/__TRONIDE_[A-Z_]+_CSP__/.test(injected)) {
                throw new Error(`Unresolved CSP placeholder in ${assetName}`)
              }
              if (injected !== source) {
                compilation.updateAsset(
                  assetName,
                  new compiler.webpack.sources.RawSource(injected),
                  asset.info
                )
              }
            })
        }
      )
    })
  }
}

// Emit pre-compressed siblings as part of the immutable production artifact.
// Keeping this in webpack (rather than a deploy-only shell step) means Docker,
// GitLab, Pages and local production builds all ship identical bytes. Nginx can
// then negotiate the .br file without loading a third-party Brotli module.
class PrecompressAssetsPlugin {
  apply (compiler) {
    compiler.hooks.thisCompilation.tap('PrecompressAssetsPlugin', (compilation) => {
      compilation.hooks.processAssets.tapPromise(
        {
          name: 'PrecompressAssetsPlugin',
          stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT
        },
        async (assets) => {
          const configuredQuality = Number(process.env.TRONIDE_BROTLI_QUALITY || 11)
          if (!Number.isInteger(configuredQuality) || configuredQuality < 0 || configuredQuality > 11) {
            throw new Error(`TRONIDE_BROTLI_QUALITY must be an integer from 0 to 11; received ${process.env.TRONIDE_BROTLI_QUALITY}`)
          }

          const assetNames = Object.keys(assets).filter((assetName) => /\.(?:css|js)$/.test(assetName))
          let cursor = 0
          // Brotli quality 11 is CPU intensive. Two workers keep build latency
          // bounded without multiplying peak memory beside webpack/Terser.
          const workerCount = Math.min(2, assetNames.length)
          const workers = Array.from({ length: workerCount }, async () => {
            while (cursor < assetNames.length) {
              const assetName = assetNames[cursor++]
              const source = compilation.getAsset(assetName).source.source()
              const input = Buffer.isBuffer(source) ? source : Buffer.from(source)
              const compressed = await brotliCompress(input, {
                params: {
                  [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
                  [zlib.constants.BROTLI_PARAM_QUALITY]: configuredQuality
                }
              })
              compilation.emitAsset(
                `${assetName}.br`,
                new compiler.webpack.sources.RawSource(compressed),
                { minimized: true, related: { source: assetName } }
              )
            }
          })
          await Promise.all(workers)
        }
      )
    })
  }
}

class VersionedEntrypointAssetsPlugin {
  apply (compiler) {
    compiler.hooks.done.tap('VersionedEntrypointAssetsPlugin', (stats) => {
      const outputPath = stats.compilation.outputOptions.path
      // The entry bundles have fixed names (runtime.js / vendor.js / main.js),
      // so the only cache-buster is this ?v= query. Deriving it from the
      // package version meant every build on a release branch shared the same
      // ?v=2.3.0 URL — browsers and the CDN then served a stale bundle for the
      // whole TTL after a deploy. Derive ?v= from each file's CONTENT instead:
      // the query changes exactly when the bundle changes, so a deploy always
      // busts the cache and an unchanged bundle keeps it.
      const tokenCache = {}
      const tokenFor = (assetName) => {
        if (tokenCache[assetName] !== undefined) return tokenCache[assetName]
        let token = packageJson.version
        try {
          const assetPath = path.join(outputPath, assetName)
          if (fs.existsSync(assetPath)) {
            token = crypto.createHash('md5').update(fs.readFileSync(assetPath)).digest('hex').slice(0, 12)
          }
        } catch (e) { /* fall back to the package version */ }
        tokenCache[assetName] = token
        return token
      }
      ;['index.html', 'release-notes.html', 'assets/plugins/restorebackupzip/index.html', 'assets/plugins/scriptRunner/index.html'].forEach((fileName) => {
        const filePath = path.join(outputPath, fileName)
        if (!fs.existsSync(filePath)) return
        let html = fs.readFileSync(filePath, 'utf8')
        // Standalone documents declare only their own entrypoints. Remove an
        // optional entry when a concrete build configuration did not emit it.
        html = html.replace(/\s*<script\s+src="((?:runtime|vendor|main|release-notes)\.js)"[^>]*><\/script>/g,
          (match, asset) => fs.existsSync(path.join(outputPath, asset)) ? match : '')
        const versionedHtml = html.replace(/(src=")((?:\/?(?:runtime|backup-restore)|vendor|main|release-notes)\.js|assets\/js\/browserfs\.min\.js|\/assets\/plugins\/restorebackupzip\/(?:restore-app|bundle)\.js|\/assets\/plugins\/scriptRunner\/(?:script-runner|console-bridge)\.js)(?:\?v=[^"]*)?(")/g,
          (match, pre, asset, post) => `${pre}${asset}?v=${tokenFor(asset.replace(/^\//, ''))}${post}`)
        if (versionedHtml !== html) fs.writeFileSync(filePath, versionedHtml)
      })

      // Keep assets/version.json in lock-step with package.json on every build.
      // The header badge reads this file first (header-panel.getLatestVersion),
      // so a hand-maintained copy silently rots — it showed 2.3.0 long after
      // package.json moved to 2.3.2. Generating it here makes the deployed
      // version honest. A stable build id keeps the metadata reproducible while
      // still exposing the CI commit when one is available.
      try {
        const versionDir = path.join(outputPath, 'assets')
        fs.mkdirSync(versionDir, { recursive: true })
        const buildId = process.env.TRONIDE_BUILD_ID || process.env.CI_COMMIT_SHA || process.env.GITHUB_SHA || packageJson.version
        fs.writeFileSync(path.join(versionDir, 'version.json'), JSON.stringify({
          version: packageJson.version,
          buildId,
          mode: stats.compilation.compiler.options.mode || process.env.NODE_ENV || 'development'
        }))
      } catch (e) { /* non-fatal: badge falls back to packageJson.version */ }
    })
  }
}

// Nx 15 adds a DefinePlugin that serializes every NX_* task variable into the
// browser bundle. That includes NX_WORKSPACE_ROOT and NX_TERMINAL_OUTPUT_PATH,
// leaking the build machine's absolute paths and task hash even in production.
// The application does not consume NX_* values at runtime; retain any
// non-Nx definitions while removing the task-runner metadata.
function stripNxClientEnvironment (plugins = []) {
  for (const plugin of plugins) {
    const definitions = plugin && plugin.definitions
    const clientEnvironment = definitions && definitions['process.env']
    if (!clientEnvironment || typeof clientEnvironment !== 'object' || Array.isArray(clientEnvironment)) continue
    definitions['process.env'] = Object.keys(clientEnvironment).reduce((safeEnvironment, key) => {
      if (!/^NX_/i.test(key)) safeEnvironment[key] = clientEnvironment[key]
      return safeEnvironment
    }, {})
  }
}

module.exports = composePlugins(withNx(), withReact(), config => {
  // @solidity-parser/parser declares `browser: { path: false }`, which makes
  // webpack resolve its internal require('path') to an empty module — the
  // parser then calls path.join at load time and throws
  // "__webpack_require__(...).join is not a function" (breaks the in-editor
  // linter). An explicit alias overrides the package's browser field and
  // routes path to the same path-browserify already used as the fallback.
  config.resolve.alias = {
    ...config.resolve.alias,
    path: require.resolve('path-browserify')
  };
  config.resolve.fallback = {
    ...config.resolve.fallback,
    "querystring": require.resolve("querystring-es3"),
    crypto: require.resolve('crypto-browserify'),
    stream: require.resolve('stream-browserify'),
    path: require.resolve('path-browserify'),
    http: require.resolve('stream-http'),
    https: require.resolve('https-browserify'),
    constants: require.resolve('constants-browserify'),
    os: false, //require.resolve("os-browserify/browser"),
    timers: false, // require.resolve("timers-browserify"),
    zlib: require.resolve('browserify-zlib'),
    'assert/strict': require.resolve('assert/'),
    fs: false,
    module: false,
    tls: false,
    net: false,
    readline: false,
    child_process: false,
    buffer: require.resolve('buffer/'),
    vm: require.resolve('vm-browserify')
  };
  config.module.rules.push(browserPackageMetadataRule);
  config.module.rules.push({
    resource: (resourcePath) => resourcePath === path.resolve(__dirname, '../../libs/remix-ui/i18n/workbench-catalogs.cjs'),
    use: [path.resolve(__dirname, 'paired-catalog-loader.cjs')]
  });
  // Pack the existing lazy AI registration in place: both languages still
  // register synchronously on AI activation, with no new chunk or preload.
  config.module.rules.push({
    resource: (resourcePath) => resourcePath === path.resolve(__dirname, '../../libs/remix-code-reader/src/locales/register.cjs'),
    use: [{ loader: path.resolve(__dirname, 'paired-catalog-loader.cjs'), options: { catalogDirectory: '.', registerRuntime: '../../../remix-ui/i18n/runtime' } }]
  });
  config.module.rules.push({
    test: /\.js$/,
    use: ['source-map-loader'],
    enforce: 'pre',
    exclude: /node_modules/, // Exclude dependencies from source map processing
  });
  if (config.mode === 'production') {
    config.devtool = false;
    config.plugins = (config.plugins || []).filter((plugin) => plugin?.constructor?.name !== 'SourceMapDevToolPlugin');
    config.plugins.push(new DropSourceMapAssetsPlugin());
    config.plugins.push(new PrecompressAssetsPlugin());
  }
  config.plugins.push(new TeachingAssetsPlugin());
  config.plugins.push(new InjectMetaCspPlugin());
  config.plugins.push(new VersionedEntrypointAssetsPlugin());
  config.plugins.push(new webpack.DefinePlugin({
    // @solidity-parser/parser loads its ANTLR tokens via fs.readFileSync
    // unless a global `BROWSER` is defined, in which case it uses the bundled
    // tokens. Define it so the parser works in the browser (in-editor linter).
    BROWSER: JSON.stringify(true),
    // Bank of AI is the v2.3.3 default provider. Set the build variable to
    // "false" as an operational kill switch if the integration must be hidden.
    'process.env.TRON_BANK_OF_AI_ENABLED': JSON.stringify(process.env.TRON_BANK_OF_AI_ENABLED || 'true'),
    // IndexedDB-backed workspaces are enabled by default. "false" remains a
    // pre-activation kill switch; runtime code refuses unsafe downgrades after
    // a browser has stored newer work in IndexedDB.
    'process.env.TRONIDE_INDEXEDDB_WORKSPACES': JSON.stringify(process.env.TRONIDE_INDEXEDDB_WORKSPACES || 'true'),
    // Public team-owned BFF base URL. It may include a reverse-proxy path;
    // keep it overridable so test and production can cut over independently.
    'process.env.TRONIDE_BUILD_SHA': JSON.stringify(process.env.CI_COMMIT_SHA || ''),
    'process.env.TRONIDE_GITHUB_BFF_ORIGIN': JSON.stringify(process.env.TRONIDE_GITHUB_BFF_ORIGIN || ''),
    'process.env.TRON_PUBLIC_TRONGRID_API_KEY': JSON.stringify(process.env.TRON_PUBLIC_TRONGRID_API_KEY || '')
  }));

  const nxWebpackConfig = config;
  stripNxClientEnvironment(nxWebpackConfig.plugins);

  const finalConfig = {
    ...nxWebpackConfig,
    devtool: config.mode === 'production' ? false : nxWebpackConfig.devtool,
    // Preserve Nx's entry object so project.json additionalEntryPoints (most
    // notably the lightweight standalone Release Notes page) are not silently
    // replaced by the workbench entry.
    entry: nxWebpackConfig.entry,
    node: {},
    output: {
      ...nxWebpackConfig.output,
      clean: true,
      scriptType: 'text/javascript',
      // Entry bundles keep fixed names and receive content-derived query tokens
      // in VersionedEntrypointAssetsPlugin. Async chunks (including the solc
      // worker) have no HTML query token, so their filename itself must change
      // with the bytes. Otherwise a deploy can keep serving an older worker
      // from the CDN under a stable numeric name such as 4726.js.
      chunkFilename: config.mode === 'production'
        ? '[name].[contenthash:12].js'
        : nxWebpackConfig.output.chunkFilename,
      devtoolModuleFilenameTemplate: 'file:///[absolute-resource-path]'
    }
  };

  // When invoked by the nx dev-server (`nx serve`), `config` already carries a
  // `devServer` block (Access-Control-Allow-Origin, historyApiFallback, ...).
  // Preserve it and add only the directive that cannot be expressed by the
  // portable meta policy. GitHub Pages uses the meta policy alone; nginx and
  // the local server can add this defense-in-depth header without duplicating
  // the complete workbench source allowlist.
  const devServer = config.devServer || nxWebpackConfig.devServer;
  if (devServer) {
    finalConfig.devServer = {
      ...devServer,
      headers: {
        ...(devServer.headers || {}),
        'Content-Security-Policy': HEADER_ONLY_POLICY,
        'X-Frame-Options': 'SAMEORIGIN',
        'X-Content-Type-Options': 'nosniff'
      }
    };
  }

  return finalConfig;
});

module.exports.stripNxClientEnvironment = stripNxClientEnvironment;
module.exports.browserPackageMetadataRule = browserPackageMetadataRule;
