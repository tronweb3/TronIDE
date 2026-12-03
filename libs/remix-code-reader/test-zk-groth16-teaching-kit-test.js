import assert from 'assert'
import test from 'node:test'
import fs from 'fs/promises'
import path from 'path'
import { webcrypto } from 'crypto'
import { fetchGroth16TeachingPackage, validateGroth16PackageManifest } from './src/services/zk-groth16-teaching-kit.js'

const root = path.resolve('apps/remix-ide/src/assets/zk-teaching/groth16')

const response = (bytes) => ({
  ok: true,
  async json () { return JSON.parse(Buffer.from(bytes).toString('utf8')) },
  async arrayBuffer () { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
})

test('Groth16 teaching package validates and downloads real fixed-hash binary assets', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'tronide-groth16-package.json'), 'utf8'))
  assert.equal(validateGroth16PackageManifest(manifest).ok, true)
  const fetchImpl = async (url) => {
    const relative = String(url).replace(/^memory:\/\//, '')
    const bytes = await fs.readFile(path.join(root, relative))
    return response(bytes)
  }
  const packageData = await fetchGroth16TeachingPackage({ fetchImpl, basePath: 'memory://', cryptoObject: webcrypto })
  assert.equal(packageData.manifest.version, 'research-v2.4.0')
  assert.equal(packageData.files['public/circuit.wasm'] instanceof Uint8Array, true)
  assert.equal(packageData.files['public/circuit.zkey'] instanceof Uint8Array, true)
  assert.match(packageData.files['README.md'], /Groth16/i)
  assert.ok(packageData.loadedBytes > 2 * 1024 * 1024)
  const { scripts } = JSON.parse(packageData.files['package.json'])
  for (const [name, command] of Object.entries(scripts)) {
    const match = /^node (\S+)$/.exec(command)
    assert.ok(match, `${name} runs a local Node entry point`)
    assert.ok(Object.hasOwn(packageData.files, match[1]), `${name} entry point is included in the downloaded files`)
  }
  assert.deepEqual(Object.keys(scripts).sort(), ['build', 'setup:demo', 'test'])
})

test('Groth16 teaching package rejects a tampered file before download success', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'tronide-groth16-package.json'), 'utf8'))
  const fetchImpl = async (url) => {
    const relative = String(url).replace(/^memory:\/\//, '')
    let bytes = await fs.readFile(path.join(root, relative))
    if (relative === 'public/valid-proof.json') {
      bytes = Buffer.from(bytes)
      bytes[0] ^= 1
    }
    return response(bytes)
  }
  await assert.rejects(fetchGroth16TeachingPackage({ fetchImpl, basePath: 'memory://', cryptoObject: webcrypto }), /integrity check failed.*valid-proof\.json/)
})

test('Groth16 teaching package rejects chain enablement and missing license evidence', () => {
  const manifest = { kind: 'tronide-groth16-teaching-package', schemaVersion: 1, educationalOnly: true, onChainWorkflow: 'enabled', provingSystem: 'Groth16', curve: 'BN254', files: [] }
  const result = validateGroth16PackageManifest(manifest)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some(error => /chain-disabled/.test(error)))
  assert.ok(result.errors.some(error => /LICENSE/.test(error)))
})

test('Groth16 source and downloadable package lock security patches consistently', async () => {
  const source = path.resolve('research/v2.4.0/zk')
  assert.equal(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'), await fs.readFile(path.join(source, 'package-lock.json'), 'utf8'), 'dependency lock stays synchronized')
  const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
  const { scripts: downloadScripts, ...downloadMetadata } = packageJson
  const { scripts: researchScripts, ...researchMetadata } = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'))
  assert.deepEqual(downloadMetadata, researchMetadata, 'package metadata and dependencies stay synchronized')
  for (const [name, command] of Object.entries(downloadScripts)) assert.equal(command, researchScripts[name])
  for (const name of ['probe:nile', 'probe:precompiles']) {
    assert.ok(researchScripts[name], `${name} remains available to research`)
    assert.equal(downloadScripts[name], undefined, `${name} is not advertised by the local-only download`)
  }
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'))
  const patchedVersions = { 'brace-expansion': '2.1.7', 'follow-redirects': '1.16.2', ws: '8.23.0' }
  for (const [dependency, version] of Object.entries(patchedVersions)) {
    assert.equal(packageJson.overrides[dependency], version)
    const entries = Object.entries(lock.packages).filter(([name]) => name.endsWith(`node_modules/${dependency}`))
    assert.ok(entries.length > 0, `${dependency} is covered by the lock`)
    for (const [name, entry] of entries) assert.equal(entry.version, version, `${name} includes the security fixes`)
  }
})
