import assert from 'assert'
import { inspectTronBoxProject } from './src/services/tronbox-project-inspector.js'

describe('TronBox project inspector', () => {
  it('parses versions and project structure without executing config', () => {
    const report = inspectTronBoxProject({
      'package.json': JSON.stringify({ dependencies: { tronbox: '4.8.0', solc: '0.8.25' } }),
      'tronbox-config.js': "module.exports = { networks: { nile: { fullNode: 'https://nile.example', network_id: '*' } }, compilers: { solc: { version: 'v0.8.25+commit' } } }",
      'contracts/Token.sol': 'contract Token {}',
      'migrations/2_deploy.js': 'module.exports = function () {}',
      'test/token.js': 'describe("token", () => {})'
    })
    assert.equal(report.readOnly, true)
    assert.equal(report.project.tronboxVersion, '4.8.0')
    assert.equal(report.project.solcVersion, 'v0.8.25+commit')
    assert.deepEqual(report.project.networks, ['nile', '*'])
    assert.deepEqual(report.project.contractFiles, ['contracts/Token.sol'])
    assert.equal(report.compatibility.tvmRuntimeVerified, false)
  })

  it('rejects traversal paths and reports incomplete projects', () => {
    const report = inspectTronBoxProject({ '../secret.env': 'KEY=secret', 'contracts/Token.sol': 'contract Token {}' })
    assert.equal(report.project.fileCount, 1)
    assert.ok(report.warnings.some((warning) => /tronbox-config/.test(warning)))
    assert.ok(!JSON.stringify(report).includes('secret'))
  })
})
