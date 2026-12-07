'use strict'
// Offline release packaging: retain the exact installed dependency graph,
// including local security patches. Never re-resolve it against npm at install.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { createRequire, isBuiltin } = require('node:module')
const { execFileSync } = require('node:child_process')

function resolvePackage (name, from) {
  if (!/^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/i.test(name)) throw new Error('Invalid dependency name')
  for (const directory of createRequire(path.join(from, 'package.json')).resolve.paths(name) || []) {
    const candidate = path.join(directory, name, 'package.json')
    if (fs.existsSync(candidate)) return fs.realpathSync(path.dirname(candidate))
  }
  throw new Error('Missing installed runtime dependency: ' + name)
}

function bundleRuntime (source, destination) {
  const modules = path.join(destination, 'node_modules')
  const cache = new Map(); const inventory = []
  const visit = (name, from, parent) => {
    if (isBuiltin(name)) return
    const resolved = resolvePackage(name, from)
    let target = cache.get(resolved)
    if (!target) {
      const manifest = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf8'))
      target = path.join(modules, '.tronide-runtime', String(cache.size))
      cache.set(resolved, target) // Insert before traversing cyclic dependencies.
      fs.cpSync(resolved, target, { recursive: true, dereference: true, filter: file => !['node_modules', '.git'].includes(path.basename(file)) })
      inventory.push({ name: manifest.name, version: manifest.version })
      const required = { ...manifest.dependencies, ...Object.fromEntries(Object.entries(manifest.peerDependencies || {}).filter(([key]) => !manifest.peerDependenciesMeta?.[key]?.optional)) }
      for (const dependency of Object.keys(required)) visit(dependency, resolved, target)
    }
    const link = path.join(parent, 'node_modules', name)
    if (!fs.existsSync(link)) {
      fs.mkdirSync(path.dirname(link), { recursive: true })
      fs.symlinkSync(path.relative(path.dirname(link), target), link, 'dir')
    }
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'))
  for (const name of Object.keys(manifest.dependencies || {})) visit(name, source, destination)
  return inventory
}

function packageRemixd ({ root, built, output, sha }) {
  if (!/^[a-f0-9]{40}$/i.test(sha || '')) throw new Error('An exact Git SHA is required')
  if (!output) throw new Error('An output directory is required')
  const archive = path.join(output, 'tronide-remixd.tgz')
  if (fs.existsSync(output)) throw new Error('Release output already exists')
  for (const file of ['src/bin/remixd.js', 'src/index.js', 'src/origins.json']) {
    if (!fs.existsSync(path.join(built, file))) throw new Error('Missing compiled helper: ' + file)
  }
  const source = path.join(root, 'libs/remixd')
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'))
  if (manifest.version !== JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version) throw new Error('Helper and IDE release versions differ')
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'tronide-remixd-release-'))
  const packaged = path.join(stage, 'package'); fs.mkdirSync(packaged)
  fs.cpSync(path.join(built, 'src'), path.join(packaged, 'src'), { recursive: true, filter: file => fs.statSync(file).isDirectory() || /(?:\.js|\.json|\.d\.ts)$/.test(file) })
  fs.chmodSync(path.join(packaged, 'src/bin/remixd.js'), 0o755)
  const inventory = bundleRuntime(source, packaged)
  for (const file of ['README.md', 'LICENSE']) fs.copyFileSync(path.join(file === 'README.md' ? source : root, file), path.join(packaged, file))
  const release = { ...manifest, scripts: {}, private: true, tronideBuild: sha }
  delete release.devDependencies
  delete release.publishConfig
  delete release.gitHead
  delete release.typings
  fs.writeFileSync(path.join(packaged, 'package.json'), JSON.stringify(release, null, 2) + '\n')
  fs.writeFileSync(path.join(packaged, 'runtime-inventory.json'), JSON.stringify(inventory, null, 2) + '\n')
  const temporary = path.join(stage, 'tronide-remixd.tgz')
  execFileSync('tar', ['-czf', temporary, '-C', stage, 'package'])
  const checksum = crypto.createHash('sha256').update(fs.readFileSync(temporary)).digest('hex')
  fs.mkdirSync(output, { recursive: true })
  fs.copyFileSync(temporary, archive, fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(path.join(output, 'SHA256SUMS'), checksum + '  tronide-remixd.tgz\n', { flag: 'wx' })
  fs.writeFileSync(path.join(output, 'release.json'), JSON.stringify({ name: manifest.name, version: manifest.version, gitSha: sha, sha256: checksum, runtimePackages: inventory.length }, null, 2) + '\n', { flag: 'wx' })
  return { archive, sha256: checksum, runtimePackages: inventory.length }
}

function assertCleanCheckout (root) {
  const status = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: root })
  if (status.length) throw new Error('Helper packaging requires a checkout without tracked and untracked changes.')
}

module.exports = { packageRemixd, bundleRuntime, assertCleanCheckout }
if (require.main === module) {
  const root = path.resolve(__dirname, '..')
  const args = process.argv.slice(2)
  if (args.length !== 2 || args[0] !== '--output') throw new Error('Usage: node scripts/package-remixd.cjs --output <new-directory>')
  assertCleanCheckout(root)
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  console.log(JSON.stringify(packageRemixd({ root, built: path.join(root, 'build/libs/remixd'), output: path.resolve(args[1]), sha })))
}
