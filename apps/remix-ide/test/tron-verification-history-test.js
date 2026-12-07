const assert = require('assert')
const history = require('../src/app/lib/tron-verification-history')

describe('TRON verification task history', () => {
  let values

  beforeEach(() => {
    values = {}
    global.window = {
      localStorage: {
        getItem: (key) => values[key] || null,
        setItem: (key, value) => { values[key] = String(value) },
        removeItem: (key) => { delete values[key] }
      }
    }
  })

  afterEach(() => {
    delete global.window
  })

  it('keeps network/source scope and never stores package contents', () => {
    const entry = history.createTronVerificationHistoryEntry({
      network: 'Nile',
      address: 'TAddress',
      sourceFingerprint: 'fingerprint-1',
      compilerVersion: 'v0.8.25+commit',
      status: 'pending',
      package: 'secret source must not be persisted',
      statusMessage: 'manual submission required',
      updatedAt: 42
    })
    assert.equal(history.upsertTronVerificationHistory(entry), true)
    const saved = values[history.STORAGE_KEY]
    assert.ok(saved.includes('fingerprint-1'))
    assert.ok(!saved.includes('secret source'))
    assert.equal(history.listTronVerificationHistory({ network: 'nile' })[0].status, 'pending')
  })

  it('updates the same deployment/source task and supports explicit states', () => {
    const base = { network: 'nile', address: 'TAddress', sourceFingerprint: 'same-source', status: 'pending', updatedAt: 1 }
    history.upsertTronVerificationHistory(history.createTronVerificationHistoryEntry(base))
    history.upsertTronVerificationHistory(history.createTronVerificationHistoryEntry({ ...base, status: 'verified', verified: true, updatedAt: 2 }))
    const entries = history.listTronVerificationHistory({})
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, 'verified')
    assert.equal(entries[0].verified, true)
  })
  it('keeps workspace provenance without hiding or rewriting legacy entries', () => {
    const base = { network: 'nile', address: 'TAddress', sourceFingerprint: 'same-source', status: 'verified' }
    for (const workspace of [undefined, 'alpha', 'beta']) {
      history.upsertTronVerificationHistory(history.createTronVerificationHistoryEntry({ ...base, workspace }))
    }
    assert.equal(history.listTronVerificationHistory().length, 3)
    assert.equal(history.listTronVerificationHistory({ workspace: 'alpha' }).length, 1)
    assert.equal(history.listTronVerificationHistory({ workspace: 'alpha' })[0].workspace, 'alpha')
    assert.equal(history.listTronVerificationHistory({ workspace: 'missing' }).length, 0)
    assert.equal(history.listTronVerificationHistory().filter(entry => !entry.workspace).length, 1)
  })

})
