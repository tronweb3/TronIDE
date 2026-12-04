'use strict'
const Module = require('module')
const fs = require('node:fs')
const path = require('node:path')
const { compileFunction } = require('node:vm')
// Use the production address parser, not a fixture-only prefix converter.
// This final leaf function is plain JS. Keep the minimal core-CI sandbox free
// of a new TypeScript runtime dependency or global loader hooks.
const utilPath = path.resolve(__dirname, '../../../../libs/remix-lib/src/util.ts')
const utilSource = fs.readFileSync(utilPath, 'utf8')
const marker = 'export function addressToHex (address) {'
if (utilSource.split(marker).length !== 2) throw new Error('Expected the production address parser exactly once')
const addressToHex = compileFunction(utilSource.slice(utilSource.indexOf(marker)).replace('export ', '') + '\nreturn addressToHex', ['ethers'])(require('ethers').ethers)

function EventManager () {
  this.listeners = {}
}

EventManager.prototype.register = function (name, handler) {
  if (!this.listeners[name]) this.listeners[name] = []
  this.listeners[name].push(handler)
}

EventManager.prototype.trigger = function (name, args) {
  ;(this.listeners[name] || []).slice().forEach(function (handler) {
    handler.apply(null, args || [])
  })
}

function loadRecorderModel (txFormat = {}) {
  var originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === '@remix-project/remix-lib') {
      return {
        EventManager: EventManager,
        util: { addressToHex },
        execution: {
          txFormat: {
            encodeData: function () { return { data: '00' } },
            linkLibraryStandardFromlinkReferences: function () { return '00' },
            ...txFormat
          },
          txHelper: {
            encodeFunctionId: function () { return '0x12345678' },
            serializeInputs: function () { return '()' },
            getFunction: function () { return { type: 'function', name: 'set' } },
            getConstructorInterface: function () { return { type: 'constructor', name: 'constructor' } },
            getFallbackInterface: function () { return { type: 'fallback', name: 'fallback' } },
            getReceiveInterface: function () { return { type: 'receive', name: 'receive' } }
          }
        }
      }
    }
    if (request === '../../../../lib/helper') return { addressToString: function (value) { return value } }
    return originalLoad.call(this, request, parent, isMain)
  }
  var modulePath = require.resolve('../../src/app/tabs/runTab/model/recorder')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
  }
}

module.exports = { EventManager, loadRecorderModel, addressToHex }
