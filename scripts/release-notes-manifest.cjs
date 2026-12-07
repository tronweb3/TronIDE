'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')

const PUBLIC_ASSETS = 'apps/remix-ide/src/assets/img/release-notes'
const PRIVATE_DIR = 'internal/release-notes-provenance'
const REQUIRED_RELEASES = ['2.3.0', '2.3.1', '2.3.2', '2.3.3', '2.4.0']
const PROVENANCE_RELEASES = ['2.3.3', '2.4.0']
const PUBLIC_FIELDS = ['schemaVersion', 'release', 'sourceNote', 'dataPolicy', 'images']
const IMAGE_FIELDS = ['id', 'original', 'png', 'webp', 'width', 'height', 'sourceImageIndex', 'originalSha256', 'pngSha256', 'webpSha256']
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const serialize = value => JSON.stringify(value, null, 2) + '\n'
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)

function requireValue (condition, message) {
  if (!condition) throw new Error(message)
}

function validatePublicManifest (manifest, expectedVersion) {
  const check = (condition, message) => requireValue(condition, 'Invalid public manifest: ' + message)
  const fields = (value, allowed) => check(object(value) && Object.keys(value).every(key => allowed.includes(key)), 'unexpected fields or object type')
  fields(manifest, PUBLIC_FIELDS)
  check(manifest.schemaVersion === 1, 'schema version')
  check(typeof manifest.release === 'string' && /^\d+\.\d+\.\d+$/.test(manifest.release), 'release version')
  if (expectedVersion !== undefined) check(manifest.release === expectedVersion, 'release does not match directory')
  for (const key of ['sourceNote', 'dataPolicy']) {
    if (has(manifest, key)) check(typeof manifest[key] === 'string' && manifest[key].trim().length > 0, 'disclosure must be text')
  }
  if (manifest.release === '2.4.0') check(typeof manifest.dataPolicy === 'string' && /deterministic demo fixtures/i.test(manifest.dataPolicy), 'demo-data disclosure is required')
  check(Array.isArray(manifest.images) && manifest.images.length > 0, 'images must be nonempty')
  const identities = new Set()
  for (const entry of manifest.images) {
    fields(entry, IMAGE_FIELDS)
    check(typeof entry.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(entry.id) && !identities.has(entry.id), 'image identity must be unique')
    identities.add(entry.id)
    check(has(entry, 'png') !== has(entry, 'original'), 'one original image is required')
    check(has(entry, 'webp'), 'WebP image is required')
    for (const key of ['original', 'png', 'webp']) {
      if (has(entry, key)) {
        const name = entry[key]
        check(typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp)$/.test(name) && !name.includes('..'), 'unsafe image filename')
        if (key === 'png' || key === 'webp') check(name.endsWith('.' + key), 'image extension')
        check(digest(entry[key + 'Sha256']), 'image SHA-256 digest')
      } else check(!has(entry, key + 'Sha256'), 'digest without image')
    }
    for (const key of ['width', 'height', 'sourceImageIndex']) {
      if (has(entry, key)) check(Number.isSafeInteger(entry[key]) && entry[key] > 0, 'positive safe integer required')
    }
  }
  // Preserve the earlier document-reference redaction, including references in
  // otherwise approved descriptive fields. Never include leaked values in errors.
  check(!/docs\.google\.com|"(?:sourceDocument|inlineObjectId)"\s*:/i.test(serialize(manifest)), 'internal document reference')
  return manifest
}

function projectPublicManifest (full) {
  requireValue(object(full) && Array.isArray(full.images), 'Invalid capture manifest')
  const select = (source, keys) => Object.fromEntries(keys.filter(key => has(source, key)).map(key => [key, source[key]]))
  const result = select(full, PUBLIC_FIELDS)
  result.images = full.images.map(entry => {
    requireValue(object(entry), 'Invalid capture image')
    return select(entry, IMAGE_FIELDS)
  })
  return validatePublicManifest(result)
}

function checkedPath (root, relative, createParents = false) {
  const parts = relative.split('/')
  requireValue(parts.length > 0 && parts.every(part => part && part !== '.' && part !== '..' && !/[\\\0]/.test(part)), 'Unsafe manifest path')
  let current = path.resolve(root)
  requireValue(fs.lstatSync(current).isDirectory() && !fs.lstatSync(current).isSymbolicLink(), 'Manifest root must be a real directory')
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index])
    const parent = index < parts.length - 1
    if (parent && createParents && !fs.existsSync(current)) fs.mkdirSync(current)
    if (!parent && createParents && !fs.existsSync(current)) {
      // existsSync follows symlinks; a dangling destination must still fail.
      try { fs.lstatSync(current); throw new Error('Manifest destination is a dangling symlink') } catch (error) { if (error.code !== 'ENOENT') throw error }
      return current
    }
    const stat = fs.lstatSync(current)
    requireValue(!stat.isSymbolicLink() && (parent ? stat.isDirectory() : stat.isFile()), 'Manifest path must be a regular file through real directories; symlinks are forbidden')
  }
  return current
}

function readRegular (root, relative) {
  return fs.readFileSync(checkedPath(root, relative))
}

function parse (bytes) {
  try { return JSON.parse(bytes.toString('utf8')) } catch (_) { throw new Error('Invalid manifest JSON') }
}

function filesBelow (root, relative = '') {
  const directory = path.join(root, relative)
  requireValue(!fs.lstatSync(directory).isSymbolicLink(), 'Public asset directory must not be a symlink')
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    requireValue(!entry.isSymbolicLink(), 'Public asset symlinks are forbidden')
    const name = relative ? relative + '/' + entry.name : entry.name
    return entry.isDirectory() ? filesBelow(root, name) : [name]
  })
}

function verifyRecords (files, read, base) {
  const manifests = files.filter(file => file.startsWith(base + '/') && file.endsWith('/manifest.json'))
  for (const version of REQUIRED_RELEASES) requireValue(manifests.includes(base + '/v' + version + '/manifest.json'), 'Required public release manifest is missing')
  const extraJson = files.some(file => file.startsWith(base + '/') && file.endsWith('.json') && !manifests.includes(file))
  requireValue(!extraJson, 'Unexpected internal or private JSON in public release assets')
  for (const file of manifests) {
    const match = file.slice(base.length + 1).match(/^v(\d+\.\d+\.\d+)\/manifest\.json$/)
    requireValue(match, 'Unexpected public manifest location')
    const manifest = validatePublicManifest(parse(read(file)), match[1])
    for (const entry of manifest.images) {
      for (const key of ['original', 'png', 'webp']) {
        if (!has(entry, key)) continue
        const image = path.posix.dirname(file) + '/' + entry[key]
        requireValue(files.includes(image), 'Public manifest image is missing')
        requireValue(sha256(read(image)) === entry[key + 'Sha256'], 'Public manifest image integrity digest mismatch')
      }
    }
  }
  return manifests.length
}

function privatePath (file) {
  return file === PRIVATE_DIR || file.startsWith(PRIVATE_DIR + '/') || file.includes('/' + PRIVATE_DIR + '/')
}

function verifyPublicTree (root, publicOnly = false) {
  if (publicOnly) requireValue(!fs.lstatSync(path.join(root, PRIVATE_DIR), { throwIfNoEntry: false }), 'Internal/private provenance cannot enter the public tree')
  return verifyRecords(filesBelow(root, PUBLIC_ASSETS), file => readRegular(root, file), PUBLIC_ASSETS)
}

function verifyArtifactTree (root) {
  const files = filesBelow(root)
  requireValue(!files.some(privatePath), 'Internal/private provenance cannot enter the public artifact')
  return verifyRecords(files, file => readRegular(root, file), 'assets/img/release-notes')
}

function verifyStagedPublicTree (root) {
  const git = args => execFileSync('git', args, { cwd: root, maxBuffer: 16 * 1024 * 1024, timeout: 15000 })
  const entries = git(['ls-files', '--stage', '-z']).toString().split('\0').filter(Boolean).map(line => {
    const match = line.match(/^(\d+) ([a-f0-9]+) (\d)\t([\s\S]+)$/)
    requireValue(match && match[3] === '0', 'Unmerged public mirror index')
    return { mode: match[1], file: match[4] }
  })
  requireValue(!entries.some(entry => privatePath(entry.file)), 'Internal/private provenance is staged for publication')
  const modes = new Map(entries.map(entry => [entry.file, entry.mode]))
  return verifyRecords(entries.map(entry => entry.file), file => {
    requireValue(modes.get(file) === '100644' || modes.get(file) === '100755', 'Public mirror asset must be a regular staged file')
    return git(['show', ':' + file])
  }, PUBLIC_ASSETS)
}

function verifyPrivateRecord (root, full, version, publicBytes) {
  requireValue(object(full) && full.release === version, 'Internal provenance version mismatch')
  requireValue(typeof full.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(full.sourceCommit), 'Internal source commit is missing')
  requireValue(full.source === 'one local production build' && digest(full.buildArtifactSha256), 'Internal production-build evidence is missing')
  const recipe = 'apps/remix-ide-pw/tests/release-notes-v' + version.replace(/\./g, '') + '-capture.spec.ts'
  requireValue(full.captureSpec === recipe, 'Internal capture recipe path mismatch')
  if (version === '2.4.0') {
    requireValue(digest(full.captureSpecSha256) && digest(full.sourceWorkingTreeDiffSha256), 'Internal capture recipe or source-diff digest is missing')
    requireValue(typeof full.dataPolicy === 'string' && full.dataPolicy.length > 0, 'Demo-data disclosure is missing')
  }
  // Older evidence did not record a recipe digest. Do not invent one now or
  // claim a historical build was reconstructed from today's source.
  if (has(full, 'captureSpecSha256')) requireValue(digest(full.captureSpecSha256) && sha256(readRegular(root, recipe)) === full.captureSpecSha256, 'Internal capture recipe digest mismatch')
  requireValue(full.publicManifestSha256 === sha256(publicBytes), 'Internal/public manifest digest mismatch')
  requireValue(serialize(projectPublicManifest(full)) === publicBytes.toString('utf8'), 'Internal evidence does not project to the exact public manifest')
}

function verifyInternalProvenance (root) {
  verifyPublicTree(root)
  for (const version of PROVENANCE_RELEASES) {
    const publicBytes = readRegular(root, PUBLIC_ASSETS + '/v' + version + '/manifest.json')
    const full = parse(readRegular(root, PRIVATE_DIR + '/v' + version + '.json'))
    verifyPrivateRecord(root, full, version, publicBytes)
  }
  return PROVENANCE_RELEASES.length
}

function writeAtomic (file, bytes, mode) {
  const temporary = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp'
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx', mode })
    fs.renameSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

function writeReleaseManifests (root, full) {
  const publicManifest = projectPublicManifest(full)
  const publicBytes = Buffer.from(serialize(publicManifest))
  const internal = { ...full, publicManifestSha256: sha256(publicBytes) }
  verifyPrivateRecord(root, internal, full.release, publicBytes)
  const privateFile = checkedPath(root, PRIVATE_DIR + '/v' + full.release + '.json', true)
  const publicFile = checkedPath(root, PUBLIC_ASSETS + '/v' + full.release + '/manifest.json', true)
  // Private failure must stop before replacing the public record. A later
  // interrupted public write leaves a detectable digest mismatch, not a pass.
  writeAtomic(privateFile, serialize(internal), 0o600)
  writeAtomic(publicFile, publicBytes, 0o644)
  return { publicFile, privateFile }
}

module.exports = { projectPublicManifest, validatePublicManifest, writeReleaseManifests, verifyInternalProvenance, verifyPublicTree, verifyArtifactTree, verifyStagedPublicTree }
