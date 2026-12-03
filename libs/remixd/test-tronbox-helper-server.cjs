'use strict'

const assert = require('node:assert/strict')
require('ts-node/register/transpile-only')
const { TronBoxHelperServer } = require('./src/services/tronboxHelperServer')
const WebSocket = require('ws')

async function main () {
  const token = '0123456789abcdef0123456789abcdef'
  const server = new TronBoxHelperServer({
    port: 36524,
    origin: 'http://127.0.0.1:18080',
    token,
    execute: async (task, context) => {
      context.report({ phase: task.type, message: 'fixed executor' })
      return { ok: true, exitCode: 0, output: 'safe', artifactPaths: ['build/Token.json'] }
    }
  })
  await server.start()
  const client = new WebSocket('ws://127.0.0.1:36524/tronbox', { origin: 'http://127.0.0.1:18080' })
  const messages = []
  try {
    await new Promise((resolve, reject) => {
      client.on('open', () => client.send(JSON.stringify({ protocol: 'tronide-tronbox-helper', protocolVersion: 1, type: 'hello', token, generation: 4 })))
      client.on('message', raw => {
        const message = JSON.parse(raw.toString()); messages.push(message)
        if (message.type === 'hello-ack') {
          client.send(JSON.stringify({ protocol: 'tronide-tronbox-helper', protocolVersion: 1, type: 'run', requestId: 'request-1', generation: 4, task: { schemaVersion: 1, type: 'compile', projectPath: '.', network: null, args: [], approved: false } }))
        }
        if (message.type === 'result') resolve()
      })
      client.on('error', reject)
      setTimeout(() => reject(new Error('helper server test timed out')), 3000)
    })
    assert.equal(messages[0].type, 'hello-ack')
    assert.equal(messages.some(message => message.type === 'progress'), true)
    const result = messages.find(message => message.type === 'result')
    assert.equal(result.result.ok, true)
    assert.deepEqual(result.result.artifactPaths, ['build/Token.json'])
  } finally {
    client.close()
    await server.close()
  }
}

main().then(() => console.log('TronBox helper server: pass')).catch(error => { console.error(error); process.exitCode = 1 })
