/*
 * Copyright 2026 [TronIDE]
 * Licensed under the Apache License, Version 2.0.
 */

import './tron-project-bundle-locales.cjs'
import sha256 from 'crypto-js/sha256.js'
import Hex from 'crypto-js/enc-hex.js'
import Base64 from 'crypto-js/enc-base64.js'
import Utf8 from 'crypto-js/enc-utf8.js'
import sha3 from 'crypto-js/sha3.js'
import { uiError } from '../../../remix-ui/i18n/messages.js'
import { hasCredentialLiteral } from './credential-content.js'
import {
  TRON_WORKSPACE_BUNDLE_KIND,
  TRON_WORKSPACE_BUNDLE_SCHEMA_VERSION,
  createWorkspaceBundle,
  validateWorkspaceBundle,
  isWorkspaceBundlePathAllowed,
  isSafeWorkspaceRelativePath
} from './tron-workspace-bundle.js'

// A project bundle is a data-only envelope around the existing source-only
// workspace bundle.  It deliberately does not contain a package installer,
// shell command, wallet backup, or deployment instruction.
export const TRON_PROJECT_BUNDLE_KIND = 'tronide-project-bundle'
export const TRON_PROJECT_BUNDLE_SCHEMA_VERSION = 1
export const MAX_PROJECT_BUNDLE_ARTIFACTS = 256
export const MAX_PROJECT_BUNDLE_ARTIFACT_BYTES = 16 * 1024 * 1024
export const MAX_PROJECT_BUNDLE_TOTAL_ARTIFACT_BYTES = 32 * 1024 * 1024
export const MAX_PROJECT_BUNDLE_COMPONENT_CHARS = 2 * 1024 * 1024
export const MAX_PROJECT_BUNDLE_JSON_CHARS = 64 * 1024 * 1024
export const MAX_PROJECT_BUNDLE_DEPENDENCIES = 256
export const MAX_PROJECT_BUNDLE_REMAPS = 256
export const TRON_PROJECT_BUNDLE_LAYER_ROOT = '.tronide/project-bundle'
export const TRON_PROJECT_BUNDLE_LAYER_SCHEMA_VERSION = 1

const SHA256 = /^[0-9a-f]{64}$/i
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const VERSION_SPEC = /^(?:[~^<>=]*\s*)?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?(?:\s*\|\|\s*(?:[~^<>=]*\s*)?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)*$/
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const SAFE_COMPONENT_KEY = /^[A-Za-z0-9_.@/~+:#=\-]{1,300}$/
const SECRET_KEY = /private|secret|mnemonic|seed|keystore|passphrase|token|password|authorization|api[-_]?key/i
const hasSecretText = value => hasCredentialLiteral(value, { includeBareHex: false })
const PROJECT_COMPONENTS = ['recorder', 'vmSnapshot', 'delivery', 'verification']

const asText = (value, max = 512) => [...String(value == null ? '' : value)].map((character) => {
  const code = character.charCodeAt(0)
  return code <= 0x1f || code === 0x7f ? ' ' : character
}).join('').slice(0, max)
const digestText = (value) => sha256(String(value == null ? '' : value)).toString(Hex)
const digestBytes = (base64) => sha256(Base64.parse(base64)).toString(Hex)
const canonicalize = (value, depth = 0, pathMaps = new Set()) => {
  if (depth > 12) throw new Error('Project bundle metadata is too deeply nested.')
  if (typeof value === 'bigint') return value.toString()
  if (Array.isArray(value)) return value.map((item) => canonicalize(item, depth + 1, pathMaps))
  if (!value || typeof value !== 'object') return value
  if (value instanceof Date || value instanceof RegExp || typeof value.toJSON === 'function') throw new Error('Project bundle metadata must contain plain JSON data.')
  return Object.keys(value).sort().reduce((result, key) => {
    // Path-keyed maps (source files and artifacts) legitimately contain names
    // such as Token.sol; only reject secret-shaped keys when they are metadata
    // fields, not workspace-relative paths.
    if (key === '__proto__' || (!SAFE_COMPONENT_KEY.test(key) && !isSafeWorkspaceRelativePath(key)) || (SECRET_KEY.test(key) && !key.includes('/') && !pathMaps.has(value))) throw new Error(`Project bundle metadata key is not allowed: ${key}.`)
    const item = value[key]
    if (item !== undefined) result[key] = canonicalize(item, depth + 1, pathMaps)
    return result
  }, {})
}
const canonicalJSON = (value, pathMaps) => JSON.stringify(canonicalize(value, 0, pathMaps))
const deepFreeze = (value) => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  Object.values(value).forEach(deepFreeze)
  return value
}
const uniqueSorted = (values) => [...new Set(values)].sort((a, b) => a.localeCompare(b))

const normalizePath = (value) => {
  return isWorkspaceBundlePathAllowed(value) ? value : null
}

// Compiled outputs are intentionally allowed in the artifact namespace even
// when their directory is named build/dist.  Credential, VCS and dependency
// paths remain blocked independently of the source-only bundle policy.
const normalizeArtifactPath = (value) => {
  const path = value
  if (!isSafeWorkspaceRelativePath(path)) return null
  if (/(?:^|\/)(?:\.git|node_modules|\.deps|cache)(?:\/|$)/i.test(path)) return null
  if (/(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|credentials?(?:\..*)?|secrets?(?:\..*)?|keystore(?:\..*)?|wallet(?:\..*)?|private[_-]?key(?:\..*)?|.*\.(?:key|pem|p12|pfx|jks|keystore))$/i.test(path)) return null
  return path
}

const normalizeCompiler = (compiler) => {
  if (!compiler || typeof compiler !== 'object' || Array.isArray(compiler)) return null
  const result = {}
  if (typeof compiler.language === 'string' && compiler.language.length <= 32) result.language = compiler.language
  if (SEMVER.test(String(compiler.version || ''))) result.version = String(compiler.version)
  if (typeof compiler.optimize === 'boolean') result.optimize = compiler.optimize
  if (Number.isSafeInteger(compiler.runs) && compiler.runs >= 0 && compiler.runs <= 10000000) result.runs = compiler.runs
  if (typeof compiler.evmVersion === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(compiler.evmVersion)) result.evmVersion = compiler.evmVersion
  if (typeof compiler.settingsHash === 'string' && SHA256.test(compiler.settingsHash)) result.settingsHash = compiler.settingsHash.toLowerCase()
  if (compiler.settings && typeof compiler.settings === 'object' && !Array.isArray(compiler.settings)) {
    const serialized = canonicalJSON(compiler.settings)
    if (serialized.length > 64000) throw new Error('Project bundle compiler settings are too large.')
    result.settings = JSON.parse(serialized)
  }
  return Object.keys(result).length ? result : null
}

const normalizeDependencies = (dependencies) => {
  if (dependencies == null) return []
  if (!Array.isArray(dependencies) || dependencies.length > MAX_PROJECT_BUNDLE_DEPENDENCIES) throw new Error(`Project bundle dependencies must be an array of at most ${MAX_PROJECT_BUNDLE_DEPENDENCIES} items.`)
  const result = dependencies.map((dependency) => {
    if (typeof dependency === 'string') {
      if (!dependency || dependency.length > 256 || hasSecretText(dependency)) throw new Error('Project bundle dependency declaration is invalid.')
      return { name: dependency }
    }
    if (!dependency || typeof dependency !== 'object' || Array.isArray(dependency)) throw new Error('Project bundle dependency declaration is invalid.')
    const item = {}
    if (typeof dependency.name !== 'string' || !/^[A-Za-z0-9@._/-]{1,160}$/.test(dependency.name)) throw new Error('Project bundle dependency name is invalid.')
    item.name = dependency.name
    if (dependency.version != null) {
      if (!VERSION_SPEC.test(String(dependency.version).trim())) throw new Error(`Dependency ${item.name} has an invalid version.`)
      item.version = String(dependency.version).trim()
    }
    if (dependency.source != null) {
      const source = String(dependency.source)
      try {
        const url = new URL(source)
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('unsafe')
        item.source = url.toString().replace(/\/$/, '')
      } catch (error) {
        if (!/^(?:npm|workspace|local):[A-Za-z0-9@._/-]{1,220}$/.test(source)) throw new Error(`Dependency ${item.name} has an unsafe source.`)
        item.source = source
      }
    }
    if (dependency.integrity != null) {
      if (!/^sha(?:256|384|512)-[A-Za-z0-9+/=]+$/.test(String(dependency.integrity))) throw new Error(`Dependency ${item.name} integrity is invalid.`)
      item.integrity = String(dependency.integrity)
    }
    return item
  })
  return result.sort((a, b) => `${a.name}@${a.version || ''}`.localeCompare(`${b.name}@${b.version || ''}`))
}

const normalizeRemappings = (remappings) => {
  if (remappings == null) return []
  if (!Array.isArray(remappings) || remappings.length > MAX_PROJECT_BUNDLE_REMAPS) throw new Error(`Project bundle remappings must be an array of at most ${MAX_PROJECT_BUNDLE_REMAPS} items.`)
  return uniqueSorted(remappings.map((mapping) => {
    const value = asText(mapping, 512).trim()
    if (!value || hasSecretText(value) || !/^[A-Za-z0-9_.@~+:/\\-]+=[A-Za-z0-9_.@~+:/\\-]+$/.test(value)) throw new Error('Project bundle remapping is invalid.')
    return value.replace(/\\/g, '/')
  }))
}

const normalizeList = (values, label, max, maxChars = 512) => {
  if (values == null) return []
  if (!Array.isArray(values) || values.length > max) throw new Error(`${label} must be an array of at most ${max} items.`)
  return uniqueSorted(values.map((value) => {
    const item = asText(value, maxChars).trim()
    if (!item || hasSecretText(item)) throw new Error(`${label} contains invalid or secret-shaped text.`)
    return item
  }))
}

const normalizeComponent = (value, name) => {
  if (value == null) return null
  let normalized
  try { normalized = canonicalize(value) } catch (error) { throw new Error(`${name} component is not portable JSON: ${error.message}`) }
  if (hasSecretText(JSON.stringify(normalized))) throw new Error(`${name} component contains secret-shaped data.`)
  const chars = JSON.stringify(normalized).length
  if (chars > MAX_PROJECT_BUNDLE_COMPONENT_CHARS) throw new Error(`${name} component exceeds the ${MAX_PROJECT_BUNDLE_COMPONENT_CHARS}-character limit.`)
  if (name === 'VM snapshot' && normalized.kind === 'tronide-vm-snapshot' && normalized.schemaVersion === 1) {
    const { contentHash, ...payload } = normalized
    const json = JSON.stringify(payload)
    const canonicalHash = '0x' + sha3(json, { outputLength: 256 }).toString(Hex)
    if (typeof contentHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(contentHash)) throw uiError('VM snapshot content hash is invalid. Export the original snapshot again before creating a project hand-off.')
    if (contentHash.toLowerCase() !== canonicalHash) {
      // Verify the original insertion-order bytes before changing their hash.
      // A parsed copy binds both computations to the same plain JSON values,
      // even if a caller supplied getters instead of a parsed snapshot.
      const { contentHash: oldHash, ...original } = value
      const legacyJSON = JSON.stringify(original)
      if ('0x' + sha3(legacyJSON, { outputLength: 256 }).toString(Hex) !== contentHash.toLowerCase() || canonicalJSON(JSON.parse(legacyJSON)) !== json) throw uiError('VM snapshot content hash is invalid. Export the original snapshot again before creating a project hand-off.')
      normalized.contentHash = canonicalHash
    }
  }
  return normalized
}

const normalizeArtifacts = (artifacts) => {
  if (artifacts == null) return { files: {}, manifest: [], totalBytes: 0 }
  if (typeof artifacts !== 'object' || Array.isArray(artifacts)) throw new Error('Project bundle artifacts must be an object keyed by relative path.')
  const paths = Object.keys(artifacts)
  if (paths.length > MAX_PROJECT_BUNDLE_ARTIFACTS) throw new Error(`Project bundle contains more than ${MAX_PROJECT_BUNDLE_ARTIFACTS} binary artifacts.`)
  const files = {}
  const manifest = []
  const seen = new Set()
  let totalBytes = 0
  for (const rawPath of paths.sort()) {
    const path = normalizeArtifactPath(rawPath)
    if (!path) throw new Error(`Artifact path is not allowed: ${rawPath}.`)
    const folded = path.toLocaleLowerCase()
    if (seen.has(folded)) throw new Error(`Artifact path collides by case: ${path}.`)
    seen.add(folded)
    const raw = artifacts[rawPath]
    const data = typeof raw === 'string' ? raw : raw?.data
    if (typeof data !== 'string' || !BASE64.test(data) || data.length % 4 !== 0) throw new Error(`Artifact ${path} must be canonical base64.`)
    const bytes = data.length ? (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : 0
    if (bytes > MAX_PROJECT_BUNDLE_ARTIFACT_BYTES) throw new Error(`Artifact ${path} exceeds the ${MAX_PROJECT_BUNDLE_ARTIFACT_BYTES}-byte limit.`)
    totalBytes += bytes
    if (totalBytes > MAX_PROJECT_BUNDLE_TOTAL_ARTIFACT_BYTES) throw new Error(`Project bundle artifacts exceed the ${MAX_PROJECT_BUNDLE_TOTAL_ARTIFACT_BYTES}-byte total limit.`)
    const mime = typeof raw === 'object' && raw?.mime ? asText(raw.mime, 120) : 'application/octet-stream'
    files[path] = data
    manifest.push({ path, encoding: 'base64', mime, bytes, sha256: digestBytes(data) })
  }
  return { files, manifest, totalBytes }
}

// IDE compiler metadata binds generated bytes to source keccak256 hashes and
// effective settings. Keep old artifacts in the backup, but do not describe a
// mixed build as complete. This is read-only: never compile or drop user files.
const artifactsMatchProject = (artifacts, sources, compiler) => {
  for (const [path, base64] of Object.entries(artifacts)) {
    if (!/_metadata\.json$/i.test(path)) continue
    try {
      const metadata = JSON.parse(Utf8.stringify(Base64.parse(base64)))
      if (!metadata.sources || !metadata.settings || !metadata.compiler?.version) return false
      for (const [sourcePath, descriptor] of Object.entries(metadata.sources)) {
        const content = sources[sourcePath]
        if (typeof content !== 'string' || descriptor.keccak256 !== '0x' + sha3(content, { outputLength: 256 }).toString(Hex)) return false
      }
      if (compiler?.version && metadata.compiler.version !== compiler.version) return false
      if (compiler?.settings) {
        const { compilationTarget, ...settings } = metadata.settings
        if (canonicalJSON(settings) !== canonicalJSON(compiler.settings)) return false
      }
    } catch (_) { return false }
  }
  return true
}

const componentDescriptor = (value) => value == null ? null : {
  present: true,
  contentHash: digestText(canonicalJSON(value)),
  chars: canonicalJSON(value).length
}

const bundleHash = (bundle) => {
  const manifest = { ...bundle.manifest }
  delete manifest.bundleHash
  return digestText(canonicalJSON({ manifest, source: bundle.source, artifacts: bundle.artifacts, components: bundle.components }, new Set([bundle.source.files, bundle.artifacts])))
}

const projectBundleLayerRoot = (bundleHash) => `${TRON_PROJECT_BUNDLE_LAYER_ROOT}/${String(bundleHash || '').toLowerCase()}`
const LAYER_HASH = /^[0-9a-f]{64}$/i
const layerManifestPath = (bundleHash) => `${projectBundleLayerRoot(bundleHash)}/manifest.json`
const layerSourcePath = (bundleHash) => `${projectBundleLayerRoot(bundleHash)}/source.json`
const layerPathPattern = new RegExp(`^${TRON_PROJECT_BUNDLE_LAYER_ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([0-9a-f]{64})/(.+)$`, 'i')
const parseLayerJSON = (value, label) => {
  if (typeof value !== 'string' || value.length > MAX_PROJECT_BUNDLE_JSON_CHARS) throw new Error(`${label || 'Project bundle layer JSON'} is missing or too large.`)
  try { return JSON.parse(value) } catch (error) { throw new Error(`${label || 'Project bundle layer JSON'} is not valid JSON.`) }
}
const safeLayerEntries = (files) => {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('Project bundle layer files must be an object.')
  const entries = Object.entries(files)
  if (entries.length > MAX_PROJECT_BUNDLE_ARTIFACTS + PROJECT_COMPONENTS.length + 8) throw new Error('Project bundle layer contains too many files.')
  const normalized = {}
  for (const [rawPath, content] of entries) {
    const match = layerPathPattern.exec(String(rawPath))
    if (!match || match[2].includes('..') || match[2].startsWith('/') || typeof content !== 'string') throw new Error(`Project bundle layer path is not allowed: ${String(rawPath).slice(0, 180)}.`)
    normalized[String(rawPath)] = content
  }
  return normalized
}

/**
 * Normalize the explicit, data-only layer restore choice.  Nothing is
 * restored by default.  `restoreLayers: true` is accepted as a concise
 * opt-in for all layers, while the object/array forms let the UI keep
 * generated artifacts separate from replay or delivery metadata.
 */
export const normalizeTronProjectBundleRestoreOptions = (options = {}) => {
  const raw = options?.restoreLayers
  const rawList = Array.isArray(raw) ? new Set(raw.map(item => String(item))) : null
  const rawObject = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  const all = raw === true || raw === 'all'
  const has = (name) => all || Boolean(rawList?.has(name)) || Boolean(rawObject?.[name])
  const components = all || rawList?.has('components') || rawObject?.components === true
    ? [...PROJECT_COMPONENTS]
    : PROJECT_COMPONENTS.filter(name => rawList?.has(name) || rawObject?.components?.[name] === true || options?.[`restore${name[0].toUpperCase()}${name.slice(1)}`] === true)
  const artifacts = all || has('artifacts') || options?.restoreArtifacts === true
  const metadata = all || has('metadata') || artifacts || components.length > 0 || options?.restoreMetadata === true
  return Object.freeze({ metadata, artifacts, components: Object.freeze(components) })
}

const layerJSON = (value) => JSON.stringify(canonicalize(value))

/**
 * Turn validated project data into a durable, non-executable workspace layer.
 * The returned paths are all under `.tronide/project-bundle/<bundleHash>`;
 * they are never written to `build/`, `dist/`, or the user's source tree.
 */
export const createTronProjectBundleLayerFiles = (bundle, options = {}) => {
  const validation = validateTronProjectBundle(bundle)
  if (!validation.ok) throw new Error(`Project bundle is invalid: ${validation.errors.join(' ')}`)
  const selection = normalizeTronProjectBundleRestoreOptions(options)
  if (!selection.metadata && !selection.artifacts && !selection.components.length) return { files: {}, paths: [], selection }
  const root = projectBundleLayerRoot(bundle.manifest.bundleHash)
  const files = {}
  const artifacts = []
  const components = []
  let source = null
  const metadataPath = `${root}/metadata.json`
  if (selection.metadata) {
    const sourcePath = layerSourcePath(bundle.manifest.bundleHash)
    const sourceContent = JSON.stringify(bundle.source)
    files[sourcePath] = sourceContent
    source = { file: sourcePath, contentHash: bundle.manifest.source.contentHash, chars: sourceContent.length, sha256: digestText(sourceContent) }
    files[metadataPath] = layerJSON({
      kind: TRON_PROJECT_BUNDLE_KIND,
      schemaVersion: TRON_PROJECT_BUNDLE_SCHEMA_VERSION,
      bundleHash: bundle.manifest.bundleHash,
      sourceContentHash: bundle.manifest.source.contentHash,
      projectManifest: bundle.manifest,
      workspaceName: bundle.manifest.workspaceName,
      compiler: bundle.manifest.compiler,
      dependencies: bundle.manifest.dependencies,
      remappings: bundle.manifest.remappings,
      missing: bundle.manifest.missing,
      reproduction: bundle.manifest.reproduction,
      componentDescriptors: bundle.manifest.components
    })
  }
  if (selection.artifacts) {
    for (const declaration of bundle.manifest.artifacts) {
      const file = `${root}/artifacts/${declaration.path}.base64`
      files[file] = bundle.artifacts[declaration.path]
      artifacts.push({ ...declaration, file })
    }
  }
  for (const name of selection.components) {
    const value = bundle.components?.[name]
    if (value == null) continue
    const file = `${root}/components/${name}.json`
    files[file] = layerJSON(value)
    components.push({ name, file, contentHash: bundle.manifest.components[name].contentHash, chars: bundle.manifest.components[name].chars })
  }
  const layerManifest = {
    kind: 'tronide-project-bundle-layer',
    schemaVersion: TRON_PROJECT_BUNDLE_LAYER_SCHEMA_VERSION,
    bundleHash: bundle.manifest.bundleHash,
    sourceContentHash: bundle.manifest.source.contentHash,
    source,
    layers: { metadata: selection.metadata, artifacts, components },
    fileCount: Object.keys(files).length + 1
  }
  files[`${root}/manifest.json`] = layerJSON(layerManifest)
  return { files, paths: Object.keys(files).sort(), manifest: layerManifest, selection }
}

/** Validate a persisted layer by rebuilding its expected, data-only files. */
export const validateTronProjectBundleLayerFiles = (bundle, files) => {
  if (!bundle) return restoreTronProjectBundleLayerFiles(files)
  const errors = []
  let layerManifest = null
  const entries = files && typeof files === 'object' && !Array.isArray(files) ? files : {}
  const manifestPath = `${projectBundleLayerRoot(bundle?.manifest?.bundleHash)}/manifest.json`
  try { layerManifest = JSON.parse(String(entries[manifestPath] || '')) } catch (error) { errors.push('Project bundle layer manifest is missing or invalid JSON.') }
  if (!layerManifest || layerManifest.kind !== 'tronide-project-bundle-layer') errors.push('Unsupported project bundle layer kind.')
  if (layerManifest?.schemaVersion !== TRON_PROJECT_BUNDLE_LAYER_SCHEMA_VERSION) errors.push('Unsupported project bundle layer schema version.')
  if (layerManifest?.bundleHash !== bundle?.manifest?.bundleHash) errors.push('Project bundle layer hash does not match the project bundle.')
  if (layerManifest?.sourceContentHash !== bundle?.manifest?.source?.contentHash) errors.push('Project bundle layer source hash does not match the project bundle.')
  if (!errors.length) {
    const selected = {
      restoreLayers: {
        metadata: layerManifest.layers?.metadata === true,
        artifacts: Array.isArray(layerManifest.layers?.artifacts) && layerManifest.layers.artifacts.length > 0,
        components: Object.fromEntries((Array.isArray(layerManifest.layers?.components) ? layerManifest.layers.components : []).map(item => [item.name, true]))
      }
    }
    let expected
    try { expected = createTronProjectBundleLayerFiles(bundle, selected) } catch (error) { errors.push(error.message || String(error)) }
    if (expected) {
      const actualPaths = Object.keys(entries).sort()
      const expectedPaths = expected.paths
      if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) errors.push('Project bundle layer files do not match the declared layer manifest.')
      for (const path of expectedPaths) if (entries[path] !== expected.files[path]) errors.push(`Project bundle layer integrity check failed for ${path}.`)
    }
  }
  return { ok: errors.length === 0, errors: errors.slice(0, 64), manifest: layerManifest }
}

/**
 * Read a persisted layer without requiring the original download.  This is
 * deliberately read-only: it never imports source, restores VM state, runs a
 * Recorder scenario, installs dependencies, or talks to a node.
 */
export const restoreTronProjectBundleLayerFiles = (files) => {
  const errors = []
  let entries
  try { entries = safeLayerEntries(files) } catch (error) { return { ok: false, complete: false, errors: [error.message || String(error)], manifest: null, bundle: null, layers: null } }
  const manifestPaths = Object.keys(entries).filter(path => path.endsWith('/manifest.json'))
  if (manifestPaths.length !== 1) errors.push('Project bundle layer must contain exactly one manifest.json.')
  const manifestPath = manifestPaths[0]
  let layerManifest = null
  try { if (manifestPath) layerManifest = parseLayerJSON(entries[manifestPath], 'Project bundle layer manifest') } catch (error) { errors.push(error.message) }
  const rootMatch = manifestPath && layerPathPattern.exec(manifestPath)
  const rootHash = rootMatch?.[1]?.toLowerCase()
  if (!layerManifest || layerManifest.kind !== 'tronide-project-bundle-layer') errors.push('Unsupported project bundle layer kind.')
  if (layerManifest?.schemaVersion !== TRON_PROJECT_BUNDLE_LAYER_SCHEMA_VERSION) errors.push('Unsupported project bundle layer schema version.')
  if (layerManifest && (!LAYER_HASH.test(String(layerManifest.bundleHash || '')) || String(layerManifest.bundleHash).toLowerCase() !== rootHash)) errors.push('Project bundle layer hash does not match its storage path.')
  if (layerManifest && (!Number.isSafeInteger(layerManifest.fileCount) || layerManifest.fileCount !== Object.keys(entries).length)) errors.push('Project bundle layer fileCount does not match its files.')
  const layers = layerManifest?.layers || {}
  const artifactsDeclared = Array.isArray(layers.artifacts) ? layers.artifacts : []
  const componentsDeclared = Array.isArray(layers.components) ? layers.components : []
  const expectedPaths = new Set(manifestPath ? [manifestPath] : [])
  const metadataPath = rootHash ? `${TRON_PROJECT_BUNDLE_LAYER_ROOT}/${rootHash}/metadata.json` : ''
  const sourcePath = rootHash ? layerSourcePath(rootHash) : ''
  if (layers.metadata === true) {
    expectedPaths.add(metadataPath); expectedPaths.add(sourcePath)
    if (layerManifest?.source?.file !== sourcePath) errors.push('Project bundle layer source descriptor is missing or unsafe.')
  }
  for (const item of artifactsDeclared) {
    const normalized = normalizeArtifactPath(item?.path)
    const expected = rootHash ? `${TRON_PROJECT_BUNDLE_LAYER_ROOT}/${rootHash}/artifacts/${item?.path}.base64` : ''
    if (!normalized || normalized !== item?.path || item?.file !== expected || item?.encoding !== 'base64' || !SHA256.test(String(item?.sha256 || ''))) errors.push('Project bundle layer artifact declaration is invalid.')
    expectedPaths.add(expected)
  }
  for (const item of componentsDeclared) {
    const expected = rootHash ? `${TRON_PROJECT_BUNDLE_LAYER_ROOT}/${rootHash}/components/${item?.name}.json` : ''
    if (!PROJECT_COMPONENTS.includes(item?.name) || item?.file !== expected || !SHA256.test(String(item?.contentHash || ''))) errors.push('Project bundle layer component declaration is invalid.')
    expectedPaths.add(expected)
  }
  if (JSON.stringify(Object.keys(entries).sort()) !== JSON.stringify([...expectedPaths].sort())) errors.push('Project bundle layer files do not match the declared layer manifest.')

  let source = null; let metadata = null
  if (entries[sourcePath] != null) {
    const descriptor = layerManifest?.source
    if (!descriptor || descriptor.sha256 !== digestText(entries[sourcePath]) || descriptor.chars !== entries[sourcePath].length) errors.push('Project bundle layer source integrity check failed.')
    try {
      source = parseLayerJSON(entries[sourcePath], 'Project bundle source snapshot')
      const checked = validateWorkspaceBundle(source)
      if (!checked.ok) errors.push(...checked.errors.map(error => `Layer source: ${error}`))
      if (descriptor?.contentHash !== source?.manifest?.contentHash || layerManifest?.sourceContentHash !== source?.manifest?.contentHash) errors.push('Project bundle layer source hash does not match its snapshot.')
    } catch (error) { errors.push(error.message) }
  }
  if (entries[metadataPath] != null) {
    try {
      metadata = parseLayerJSON(entries[metadataPath], 'Project bundle layer metadata')
      if (metadata?.kind !== TRON_PROJECT_BUNDLE_KIND || metadata?.bundleHash !== rootHash || metadata?.projectManifest?.bundleHash !== rootHash) errors.push('Project bundle layer metadata is not bound to its bundle hash.')
    } catch (error) { errors.push(error.message) }
  }
  const artifacts = {}; const components = {}
  for (const item of artifactsDeclared) {
    const data = entries[item.file]
    if (data == null) continue
    const bytes = data.length ? (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : 0
    if (!BASE64.test(data) || data.length % 4 !== 0 || bytes !== item.bytes || item.sha256.toLowerCase() !== digestBytes(data)) errors.push(`Project bundle layer artifact integrity check failed for ${item.path}.`)
    else artifacts[item.path] = data
  }
  for (const item of componentsDeclared) {
    try {
      const value = parseLayerJSON(entries[item.file], `${item.name} component`)
      const json = canonicalJSON(value)
      if (item.contentHash !== digestText(json) || item.chars !== json.length) errors.push(`${item.name} component integrity check failed.`)
      else components[item.name] = value
    } catch (error) { errors.push(error.message) }
  }
  const originalArtifacts = new Set(metadata?.projectManifest?.artifacts?.map(item => item?.path).filter(Boolean) || [])
  const selectedArtifacts = new Set(artifactsDeclared.map(item => item?.path).filter(Boolean))
  const missing = [...originalArtifacts].filter(path => !selectedArtifacts.has(path))
  for (const name of PROJECT_COMPONENTS) if (metadata?.projectManifest?.components?.[name]?.present && !Object.prototype.hasOwnProperty.call(components, name)) missing.push(`${name} component`)
  const completeLayers = originalArtifacts.size === selectedArtifacts.size && [...originalArtifacts].every(path => selectedArtifacts.has(path)) && PROJECT_COMPONENTS.every(name => !metadata?.projectManifest?.components?.[name]?.present || Object.prototype.hasOwnProperty.call(components, name))
  let bundle = null
  if (!errors.length && source && metadata?.projectManifest && completeLayers) {
    const candidate = { manifest: metadata.projectManifest, source, artifacts, components: Object.fromEntries(PROJECT_COMPONENTS.map(name => [name, components[name] == null ? null : components[name]])) }
    const checked = validateTronProjectBundle(candidate)
    if (checked.ok) bundle = deepFreeze(candidate)
    else errors.push(...checked.errors.map(error => `Recovered project: ${error}`))
  }
  return { ok: errors.length === 0, complete: errors.length === 0 && Boolean(bundle), errors: errors.slice(0, 64), manifest: layerManifest, source, metadata, bundle, layers: { artifacts, components }, missing: missing.slice(0, 64), files: entries }
}

export const createTronProjectBundle = ({
  workspace,
  compiler,
  dependencies = [],
  remappings = [],
  artifacts = {},
  recorder,
  vmSnapshot,
  delivery,
  verification,
  missing = [],
  reproduction = [],
  createdAt = new Date().toISOString()
} = {}) => {
  const source = validateWorkspaceBundle(workspace)
  if (!source.ok) throw new Error(`Source workspace bundle is invalid: ${source.errors.join(' ')}`)
  const normalizedCompiler = normalizeCompiler(compiler)
  const normalizedMissing = normalizeList(missing, 'Project bundle missing items', 64)
  if (!normalizedCompiler && !normalizedMissing.some((item) => /compiler/i.test(item))) normalizedMissing.push('compiler settings/version')
  const normalizedArtifacts = normalizeArtifacts(artifacts)
  const normalizedReproduction = normalizeList(reproduction, 'Project bundle reproduction notes', 64, 2000)
  if (!artifactsMatchProject(normalizedArtifacts.files, source.files, normalizedCompiler)) {
    const gap = 'Compiled artifacts do not match the exported sources or compiler settings.'
    if (!normalizedMissing.includes(gap)) normalizedMissing.push(gap)
    const note = 'Recompile the exported sources before using the generated artifacts.'
    if (!normalizedReproduction.includes(note)) normalizedReproduction.push(note)
  }
  const components = {
    recorder: normalizeComponent(recorder, 'Recorder'),
    vmSnapshot: normalizeComponent(vmSnapshot, 'VM snapshot'),
    delivery: normalizeComponent(delivery, 'DApp delivery'),
    verification: normalizeComponent(verification, 'Verification')
  }
  const manifest = {
    kind: TRON_PROJECT_BUNDLE_KIND,
    schemaVersion: TRON_PROJECT_BUNDLE_SCHEMA_VERSION,
    generatedBy: 'TronIDE 2.4.0',
    createdAt: asText(createdAt, 64),
    workspaceName: source.manifest.workspaceName,
    completeness: normalizedMissing.length ? 'incomplete' : 'complete',
    source: {
      kind: TRON_WORKSPACE_BUNDLE_KIND,
      schemaVersion: TRON_WORKSPACE_BUNDLE_SCHEMA_VERSION,
      contentHash: source.manifest.contentHash,
      fileCount: source.manifest.fileCount,
      totalChars: source.manifest.totalChars
    },
    compiler: normalizedCompiler,
    dependencies: normalizeDependencies(dependencies),
    remappings: normalizeRemappings(remappings),
    artifacts: normalizedArtifacts.manifest,
    missing: normalizedMissing,
    reproduction: normalizedReproduction,
    components: {
      recorder: componentDescriptor(components.recorder),
      vmSnapshot: componentDescriptor(components.vmSnapshot),
      delivery: componentDescriptor(components.delivery),
      verification: componentDescriptor(components.verification)
    },
    totalArtifactBytes: normalizedArtifacts.totalBytes,
    totalBytes: normalizedArtifacts.totalBytes + source.manifest.totalChars
  }
  const bundle = {
    manifest,
    source: workspace,
    artifacts: normalizedArtifacts.files,
    components
  }
  manifest.bundleHash = bundleHash(bundle)
  if (JSON.stringify(bundle).length > MAX_PROJECT_BUNDLE_JSON_CHARS) throw new Error('Project bundle exceeds the expanded JSON size limit.')
  return deepFreeze(bundle)
}

const validateComponents = (components, manifest, errors) => {
  if (!components || typeof components !== 'object' || Array.isArray(components)) {
    errors.push('Project bundle components are missing.')
    return
  }
  for (const name of PROJECT_COMPONENTS) {
    const value = components[name]
    const descriptor = manifest.components?.[name]
    if (value == null) {
      if (descriptor?.present) errors.push(`${name} component payload is missing.`)
      continue
    }
    try {
      const json = canonicalJSON(value)
      if (json.length > MAX_PROJECT_BUNDLE_COMPONENT_CHARS) errors.push(`${name} component exceeds the size limit.`)
      if (hasSecretText(json)) errors.push(`${name} component contains secret-shaped data.`)
      if (!descriptor?.present || descriptor.contentHash !== digestText(json) || descriptor.chars !== json.length) errors.push(`${name} component descriptor does not match its payload.`)
    } catch (error) { errors.push(`${name} component is not portable JSON: ${error.message}`) }
  }
}

export const validateTronProjectBundle = (bundle, { excludeSensitive = false } = {}) => {
  const errors = []
  const warnings = []
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) errors.push('Project bundle must be a JSON object.')
  const manifest = bundle?.manifest
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) errors.push('Project bundle manifest is missing.')
  if (manifest?.kind !== TRON_PROJECT_BUNDLE_KIND) errors.push('Unsupported project bundle kind.')
  if (manifest?.schemaVersion !== TRON_PROJECT_BUNDLE_SCHEMA_VERSION) errors.push('Unsupported project bundle schema version.')
  if (manifest && !['complete', 'incomplete'].includes(manifest.completeness)) errors.push('Project bundle completeness is invalid.')
  if (manifest && typeof manifest.workspaceName !== 'string') errors.push('Project bundle workspaceName is missing.')
  const source = validateWorkspaceBundle(bundle?.source, { excludeSensitive })
  if (!source.ok) errors.push(...source.errors.map((error) => `Source: ${error}`))
  if (manifest?.source && source.ok) {
    for (const key of ['kind', 'schemaVersion', 'contentHash', 'fileCount', 'totalChars']) {
      const expected = key === 'kind' ? source.manifest.kind : key === 'schemaVersion' ? source.manifest.schemaVersion : source.manifest[key]
      if (manifest.source[key] !== expected) errors.push(`Project bundle source ${key} does not match the embedded source bundle.`)
    }
  } else if (manifest) errors.push('Project bundle source descriptor is missing.')
  if (manifest && manifest.compiler != null && !normalizeCompiler(manifest.compiler)) errors.push('Project bundle compiler settings are invalid.')
  try { normalizeDependencies(manifest?.dependencies || []) } catch (error) { errors.push(error.message) }
  try { normalizeRemappings(manifest?.remappings || []) } catch (error) { errors.push(error.message) }
  try { normalizeList(manifest?.missing || [], 'Project bundle missing items', 64) } catch (error) { errors.push(error.message) }
  try { normalizeList(manifest?.reproduction || [], 'Project bundle reproduction notes', 64, 2000) } catch (error) { errors.push(error.message) }
  if (manifest?.completeness === 'complete' && Array.isArray(manifest.missing) && manifest.missing.length) errors.push('A complete project bundle cannot list missing components.')

  const artifacts = bundle?.artifacts
  const artifactEntries = artifacts && typeof artifacts === 'object' && !Array.isArray(artifacts) ? Object.entries(artifacts) : []
  if (!artifacts || typeof artifacts !== 'object' || Array.isArray(artifacts)) errors.push('Project bundle artifacts are missing.')
  if (artifactEntries.length > MAX_PROJECT_BUNDLE_ARTIFACTS) errors.push(`Project bundle contains more than ${MAX_PROJECT_BUNDLE_ARTIFACTS} binary artifacts.`)
  const declaredArtifacts = Array.isArray(manifest?.artifacts) ? manifest.artifacts : []
  if (!Array.isArray(manifest?.artifacts)) errors.push('Project bundle artifact manifest is missing.')
  if (declaredArtifacts.length !== artifactEntries.length) errors.push('Project bundle artifact manifest does not match its payload.')
  const seen = new Set()
  let totalArtifactBytes = 0
  for (const [rawPath, data] of artifactEntries.slice(0, MAX_PROJECT_BUNDLE_ARTIFACTS)) {
    const path = normalizeArtifactPath(rawPath)
    if (!path) { errors.push(`Artifact path is not allowed: ${rawPath}.`); continue }
    const folded = path.toLocaleLowerCase()
    if (seen.has(folded)) errors.push(`Artifact path collides by case: ${path}.`)
    seen.add(folded)
    if (typeof data !== 'string' || !BASE64.test(data) || data.length % 4 !== 0) { errors.push(`Artifact ${path} must be canonical base64.`); continue }
    const bytes = data.length ? (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) : 0
    totalArtifactBytes += bytes
    if (bytes > MAX_PROJECT_BUNDLE_ARTIFACT_BYTES) errors.push(`Artifact ${path} exceeds the size limit.`)
    const declaration = declaredArtifacts.find((item) => item?.path === path)
    if (!declaration || declaration.encoding !== 'base64' || declaration.bytes !== bytes || !SHA256.test(String(declaration.sha256 || '')) || declaration.sha256.toLowerCase() !== digestBytes(data)) errors.push(`Artifact manifest integrity check failed for ${path}.`)
  }
  if (totalArtifactBytes > MAX_PROJECT_BUNDLE_TOTAL_ARTIFACT_BYTES) errors.push('Project bundle artifacts exceed the total size limit.')
  if (manifest && manifest.totalArtifactBytes !== totalArtifactBytes) errors.push('Project bundle totalArtifactBytes does not match its payload.')
  validateComponents(bundle?.components, manifest || {}, errors)
  if (manifest && (!SHA256.test(String(manifest.bundleHash || '')) || (source.ok && bundleHash(bundle) !== String(manifest.bundleHash).toLowerCase())) && errors.length < 64) errors.push('Project bundle integrity hash does not match its contents.')
  if (manifest && Number.isSafeInteger(manifest.totalBytes) && source.ok && manifest.totalBytes !== totalArtifactBytes + source.manifest.totalChars) errors.push('Project bundle totalBytes does not match its contents.')
  try {
    if (JSON.stringify(bundle).length > MAX_PROJECT_BUNDLE_JSON_CHARS) errors.push('Project bundle exceeds the expanded JSON size limit.')
  } catch (error) { errors.push('Project bundle is not serializable JSON.') }
  if (manifest?.completeness === 'incomplete') warnings.push('This project bundle is incomplete; inspect missing and reproduction fields before attempting a local build.')
  return {
    ok: errors.length === 0,
    complete: errors.length === 0 && manifest?.completeness === 'complete',
    errors: errors.slice(0, 64),
    warnings: warnings.slice(0, 16),
    manifest: manifest || null,
    source: source.ok ? source : null,
    summary: {
      fileCount: source.summary?.fileCount || 0,
      totalChars: source.summary?.totalChars || 0,
      artifactCount: artifactEntries.length,
      totalArtifactBytes,
      completeness: manifest?.completeness || 'invalid'
    }
  }
}

// Migration is an import-only policy. Verify both original envelopes before
// deriving a new source bundle; never persist the original sensitive source in
// metadata.json/source.json or retain outputs tied to the removed source set.
export const prepareTronProjectBundleImport = (bundle) => {
  const validation = validateTronProjectBundle(bundle, { excludeSensitive: true })
  if (!validation.ok) return { ...validation, bundle: null }
  const omissions = validation.source.warnings.filter(message => message.startsWith('Excluded '))
  if (!omissions.length) return { ...validation, bundle }
  // Reject before a preview ID or destination can be created. Old outputs are
  // tied to the excluded sources and cannot make this empty import useful.
  if (!Object.keys(validation.source.files).length) return { ...validation, ok: false, complete: false, errors: ['No files to import.'], bundle: null }
  const source = validation.source
  const metadata = { ...(source.manifest.metadata || {}) }
  if (!Object.prototype.hasOwnProperty.call(source.files, metadata.currentFile)) delete metadata.currentFile
  const workspace = createWorkspaceBundle({ workspaceName: source.manifest.workspaceName, files: source.files, metadata, createdAt: source.manifest.createdAt || '' })
  const filtered = createTronProjectBundle({
    workspace,
    compiler: bundle.manifest.compiler,
    dependencies: bundle.manifest.dependencies,
    remappings: bundle.manifest.remappings,
    missing: [...(bundle.manifest.missing || []).slice(0, 62), 'Source files excluded by the current privacy policy.', 'Rebuild artifacts and re-export optional components for the filtered sources.'],
    reproduction: bundle.manifest.reproduction,
    createdAt: bundle.manifest.createdAt || ''
  })
  return { ...validateTronProjectBundle(filtered), bundle: filtered, warnings: [...omissions, 'Sensitive source files were excluded. Original artifacts and optional components will not be restored; rebuild them from the imported sources.'] }
}

/**
 * Read-only import preview.  It reports components and missing data but never
 * executes, installs, compiles, restores, signs, or writes anything.
 */
export const previewTronProjectBundle = (bundle) => {
  const validation = validateTronProjectBundle(bundle)
  if (!validation.ok) return { ok: false, errors: validation.errors, warnings: validation.warnings, components: [], missing: [] }
  const components = PROJECT_COMPONENTS.filter(name => bundle.components?.[name] != null)
  return {
    ok: true,
    complete: validation.complete,
    errors: [],
    warnings: validation.warnings,
    components,
    missing: [...(validation.manifest.missing || [])],
    reproduction: [...(validation.manifest.reproduction || [])],
    summary: validation.summary,
    manifest: validation.manifest
  }
}
