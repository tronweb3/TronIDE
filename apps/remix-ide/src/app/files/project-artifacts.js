/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { MAX_WORKSPACE_BUNDLE_FILES } from '../../../../../libs/remix-code-reader/src/services/tron-workspace-bundle.js'
import { isCredentialPath } from '../../../../../libs/remix-code-reader/src/services/credential-path.js'
import { hasCredentialLiteral, hasAmbiguousCredentialExpression } from '../../../../../libs/remix-code-reader/src/services/credential-content.js'
import { fileReviewWarning } from '../../../../../libs/remix-code-reader/src/services/fileReviewCopy.js'

// Optional project artifacts are data-only and retain the same screening as source.
function projectArtifactBase64 (content) {
  const value = String(content == null ? '' : content)
  const marker = value.match(/^data:[^;,]+;base64,([A-Za-z0-9+/=]+)$/)
  if (marker) return marker[1]
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export async function collectProjectArtifacts (dir = '/', result = { files: {}, skipped: [], safetyWarnings: [] }, depth = 0) {
  if (depth > 12) throw new Error('Project artifact backup exceeds the maximum directory depth (12). No backup was created.')
  let entries = {}
  try { entries = await this._readdir(dir) || {} } catch (error) {
    result.skipped.push({ path: String(dir || '/'), reason: 'artifact directory could not be read' })
    return result
  }
  for (const key of Object.keys(entries).sort()) {
    const entry = entries[key]
    const relative = String(key || '').replace(/^\/+/, '')
    if (!relative) continue
    if (entry && entry.isDirectory) {
      if (/(?:^|\/)(?:\.git|node_modules|\.deps|cache|coverage|\.tronide\/project-bundle)(?:\/|$)/i.test(relative)) continue
      await this._collectProjectArtifacts(key, result, depth + 1)
      continue
    }
    if (!/(?:^|\/)(?:artifacts|build|dist)\//i.test(relative)) continue
    if (isCredentialPath(relative)) {
      result.skipped.push({ path: relative, reason: 'sensitive artifact path' })
      continue
    }
    if (Object.keys(result.files).length >= MAX_WORKSPACE_BUNDLE_FILES) throw new Error(`Project artifact backup exceeds the ${MAX_WORKSPACE_BUNDLE_FILES}-file limit. No backup was created.`)
    try {
      const content = await this._readFile(key)
      if (hasCredentialLiteral(content, { sourcePath: relative, includeBareHex: false })) {
        result.skipped.push({ path: relative, reason: 'credential-shaped content' })
        continue
      }
      if (hasCredentialLiteral(content, { sourcePath: relative })) (result.safetyWarnings ||= []).push({ path: relative, reason: 'Unprefixed 32-byte value: check that it is not a private key before sharing.' })
      if (hasAmbiguousCredentialExpression(content, { sourcePath: relative })) (result.safetyWarnings ||= []).push(fileReviewWarning(relative))
      result.files[relative] = { data: projectArtifactBase64(content), mime: 'application/json' }
    } catch (error) {
      result.skipped.push({ path: relative, reason: 'artifact could not be read' })
    }
  }
  return result
}

export async function collectProjectMetadata () {
  const metadata = { dependencies: [], remappings: [], skipped: [] }
  const readOptional = async (path) => {
    try {
      if (!await this._exists(path)) return null
      const content = await this._readFile(path)
      return typeof content === 'string' ? content : null
    } catch (error) {
      metadata.skipped.push({ path, reason: 'project metadata could not be read' })
      return null
    }
  }
  const packageText = await readOptional('package.json')
  const lockText = await readOptional('package-lock.json')
  const lockedVersions = {}
  if (lockText) {
    try {
      const lock = JSON.parse(lockText)
      const packages = lock?.packages && typeof lock.packages === 'object' ? lock.packages : {}
      for (const [path, value] of Object.entries(packages)) {
        const name = path === '' ? null : path.replace(/^node_modules\//, '')
        if (name && value && typeof value.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(value.version)) lockedVersions[name] = value.version
      }
    } catch (error) { metadata.skipped.push({ path: 'package-lock.json', reason: 'lockfile is not valid JSON' }) }
  }
  if (packageText) {
    try {
      const manifest = JSON.parse(packageText)
      const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      const seen = new Set()
      for (const section of sections) {
        const values = manifest?.[section]
        if (!values || typeof values !== 'object' || Array.isArray(values)) continue
        for (const [name, version] of Object.entries(values)) {
          if (seen.has(name)) continue
          seen.add(name)
          const item = { name }
          if (lockedVersions[name]) item.version = lockedVersions[name]
          else if (typeof version === 'string' && /^(?:[~^<>=]*\s*)?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?(?:\s*\|\|\s*(?:[~^<>=]*\s*)?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)*$/.test(version.trim())) item.version = version.trim()
          else if (typeof version === 'string' && version.trim()) metadata.skipped.push({ path: `package.json#${section}.${name}`, reason: 'unsupported dependency version specifier' })
          item.source = `npm:${name}`
          metadata.dependencies.push(item)
        }
      }
    } catch (error) {
      metadata.skipped.push({ path: 'package.json', reason: 'package manifest is not valid JSON' })
    }
  }
  const remappingsText = await readOptional('remappings.txt')
  if (remappingsText) metadata.remappings.push(...remappingsText.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')))
  const foundryText = await readOptional('foundry.toml')
  if (foundryText) {
    const match = foundryText.match(/remappings\s*=\s*\[([\s\S]*?)\]/i)
    if (match) metadata.remappings.push(...[...match[1].matchAll(/['"]([^'"]+)['"]/g)].map(item => item[1]))
  }
  return metadata
}
