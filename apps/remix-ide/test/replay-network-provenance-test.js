/* Dynamic coverage that every transaction produced by a restricted replay
 * inherits the RunTab caller-provenance marker before Blockchain.runTx. */

'use strict'

var test = require('tape')
var networkSecurity = require('../src/blockchain/transaction-network-security')
var { EventManager, loadRecorderModel } = require('./helpers/recorder-model-fixture')

function replayRecords () {
  return [1, 2].map(function (timestamp) {
    return {
      timestamp: timestamp,
      record: { from: 'TSender', to: 'TExisting', type: 'function', abi: 'abi-key', name: 'set', inputs: '()', parameters: [] }
    }
  })
}

function runReplay (Recorder, securityContext) {
  return new Promise(function (resolve) {
    var marked = []
    var blockchain = {
      event: new EventManager(),
      runTx: function (record, confirmationCb, continueCb, promptCb, callback) {
        marked.push(networkSecurity.isExternalPluginTransaction(record))
        callback(null, {}, null)
      }
    }
    var recorder = new Recorder(blockchain)
    recorder.event.register('replayEnded', function () { resolve(marked) })
    recorder.run(
      replayRecords(), [], {}, { 'abi-key': [{ type: 'function', name: 'set', inputs: [] }] }, {},
      function () {}, function () {}, function () {}, function () {}, function () {}, function () {}, securityContext
    )
  })
}

test('restricted replay marks every record while manual replay stays unchanged', async function (t) {
  var Recorder = loadRecorderModel()
  var restricted = networkSecurity.markExternalPluginTransaction({})
  t.deepEqual(await runReplay(Recorder, restricted), [true, true], 'each transaction in a restricted batch inherits provenance')
  t.deepEqual(await runReplay(Recorder, null), [false, false], 'manual/native replay records remain unrestricted')
  t.end()
})
