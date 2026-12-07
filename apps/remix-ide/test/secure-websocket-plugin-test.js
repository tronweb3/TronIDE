/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0
 */

'use strict'

var Module = require('module')
var fs = require('fs')
var path = require('path')
var test = require('tape')

var source = fs.readFileSync(path.join(__dirname, '../src/app/components/secure-websocket-plugin.js'), 'utf8')
var managerSource = fs.readFileSync(path.join(__dirname, '../src/app/components/plugin-manager-component.js'), 'utf8')

function loadConnectorWithStubs () {
  var originalLoad = Module._load
  function WebsocketPlugin (profile) {
    this.profile = profile
  }
  Module._load = function (request, parent, isMain) {
    if (request === '@remixproject/engine-web') return { WebsocketPlugin: WebsocketPlugin }
    return originalLoad.call(this, request, parent, isMain)
  }
  var babelRegister = require('@babel/register')
  babelRegister({ extensions: ['.js'], cache: false })
  var modulePath = require.resolve('../src/app/components/secure-websocket-plugin')
  delete require.cache[modulePath]
  try {
    return require(modulePath)
  } finally {
    Module._load = originalLoad
    babelRegister.revert()
  }
}

test('local WebSocket plugins wait for a bounded handshake before activation', function (t) {
  t.plan(11)

  t.ok(source.indexOf('export class SecureWebsocketPlugin extends WebsocketPlugin') !== -1, 'local WebSocket plugins use a hardened connector')
  t.ok(source.indexOf('PLUGIN_CONNECT_TIMEOUT_MS = 20000') !== -1, 'activation has a finite handshake timeout')
  t.ok(source.indexOf('return this._openSocket(timeoutMs)') !== -1, 'connect waits for the initial socket handshake')
  t.ok(source.indexOf('await this.handshake()') !== -1, 'the plugin handshake completes before activation resolves')
  t.ok(source.indexOf("socket.addEventListener('error', onError)") !== -1, 'socket errors reject activation')
  t.ok(source.indexOf('did not finish loading') !== -1, 'silent daemons report a bounded failure')
  t.ok(source.indexOf('this.onclose(event)') !== -1, 'established sockets invoke the owned reconnect handler')
  t.ok(source.indexOf('new window.AbortController()') !== -1, 'token negotiation is cancellable')
  t.ok(source.indexOf('Promise.race([') !== -1, 'token retrieval cannot outlive its deadline')
  t.ok(source.indexOf('connectToLocalService') !== -1, 'token retrieval and WebSocket handshake share one deadline')
  t.ok(managerSource.indexOf('new SecureWebsocketPlugin(profile)') !== -1, 'Plugin Manager uses the hardened connector for local WebSockets')
  t.end()
})

test('local session token retrieval rejects a wedged daemon', async function (t) {
  var connector = loadConnectorWithStubs()
  var originalWindow = global.window
  var requestSignal
  global.window = {
    location: { origin: 'https://test.tronide.allsandlab.com' },
    AbortController: global.AbortController,
    fetch: function (url, options) {
      requestSignal = options.signal
      return new Promise(function () {})
    }
  }

  try {
    var error
    try {
      await connector.requestLocalSessionUrl('ws://127.0.0.1:65520', 10)
    } catch (caught) {
      error = caught
    }
    t.ok(error && /token request timed out/.test(error.message), 'a silent token endpoint returns an actionable timeout')
    t.ok(requestSignal && requestSignal.aborted, 'the timed-out HTTP request is aborted')
  } finally {
    global.window = originalWindow
  }
  t.end()
})

test('local service connection shares one timeout budget', async function (t) {
  var connector = loadConnectorWithStubs()
  var originalWindow = global.window
  global.window = {
    location: { origin: 'https://test.tronide.allsandlab.com' },
    AbortController: global.AbortController,
    fetch: function () {
      return new Promise(function (resolve) {
        setTimeout(function () {
          resolve({
            ok: true,
            json: async function () { return { token: '0123456789abcdef0123456789abcdef' } }
          })
        }, 15)
      })
    }
  }

  try {
    var plugin = Object.create(connector.SecureWebsocketPlugin.prototype)
    plugin._connectWithTimeout = function (url, timeoutMs) { return { url: url, timeoutMs: timeoutMs } }
    var connection = await plugin.connectToLocalService('ws://127.0.0.1:65520', 50)
    t.ok(connection.url.includes('remixdToken=0123456789abcdef0123456789abcdef'), 'the authenticated URL reaches the WebSocket stage')
    t.ok(connection.timeoutMs > 0 && connection.timeoutMs < 50, 'the handshake receives only the remaining activation budget')
  } finally {
    global.window = originalWindow
  }
  t.end()
})
