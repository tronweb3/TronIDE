import assert from 'assert'
import { TronBoxHelperChannel, validateTronBoxHelperEndpoint } from './src/services/tronbox-helper-channel.js'

class FakeSocket {
  static instances = []
  constructor (url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    this.closed = false
    FakeSocket.instances.push(this)
    queueMicrotask(() => { this.readyState = 1; this.onopen?.() })
  }

  send (value) {
    const message = JSON.parse(value)
    this.sent.push(message)
    if (message.type === 'hello') {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'hello-ack', protocol: message.protocol, protocolVersion: message.protocolVersion, generation: message.generation, sessionId: 'local-session' }) }))
    } else if (message.type === 'run') {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'progress', requestId: message.requestId, generation: message.generation, phase: 'compile', message: 'running' }) }))
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'result', requestId: message.requestId, generation: message.generation, taskId: 'helper-task', result: { ok: true, exitCode: 0, output: 'compiled' } }) }))
    }
  }

  close () {
    this.closed = true
    this.readyState = 3
    this.onclose?.()
  }
}

describe('TronBox helper channel', () => {
  it('accepts only loopback, token-free endpoint URLs', () => {
    assert.equal(validateTronBoxHelperEndpoint('ws://127.0.0.1:65524/tronbox').ok, true)
    assert.equal(validateTronBoxHelperEndpoint('ws://evil.example/tronbox').ok, false)
    assert.equal(validateTronBoxHelperEndpoint('ws://127.0.0.1:65524/tronbox?token=leak').ok, false)
    assert.equal(validateTronBoxHelperEndpoint('ws://127.0.0.1:65524/other').ok, false)
  })

  it('performs a protocol/version/generation handshake and forwards progress/results', async () => {
    const events = []
    const channel = new TronBoxHelperChannel({ url: 'ws://127.0.0.1:65524/tronbox', token: '0123456789abcdef0123456789abcdef', generation: 7, WebSocketImpl: FakeSocket, onEvent: event => events.push(event) })
    const progress = []
    const result = await channel.execute({ type: 'compile', projectPath: '.', args: [] }, { report: event => progress.push(event) })
    assert.equal(result.ok, true)
    assert.equal(result.taskId, 'helper-task')
    assert.deepEqual(progress, [{ phase: 'compile', message: 'running' }])
    assert.equal(events.some(event => event.type === 'connected'), true)
    assert.equal(FakeSocket.instances[0].sent[0].token, '0123456789abcdef0123456789abcdef')
  })

  it('rejects a stale handshake and propagates cancellation to the helper', async () => {
    class BadHandshake extends FakeSocket {
      send (value) {
        const message = JSON.parse(value)
        this.sent.push(message)
        if (message.type === 'hello') queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'hello-ack', protocol: 'wrong', protocolVersion: 1, generation: message.generation }) }))
      }
    }
    const bad = new TronBoxHelperChannel({ url: 'ws://127.0.0.1:65524/tronbox', token: '0123456789abcdef0123456789abcdef', WebSocketImpl: BadHandshake })
    await assert.rejects(bad.connect(), /handshake/i)

    class HoldSocket extends FakeSocket {
      send (value) {
        const message = JSON.parse(value)
        this.sent.push(message)
        if (message.type === 'hello') queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'hello-ack', protocol: message.protocol, protocolVersion: message.protocolVersion, generation: message.generation }) }))
      }
    }
    const controller = new AbortController()
    const hold = new TronBoxHelperChannel({ url: 'ws://127.0.0.1:65524/tronbox', token: '0123456789abcdef0123456789abcdef', WebSocketImpl: HoldSocket })
    const pending = hold.execute({ type: 'test', projectPath: '.', args: [] }, { signal: controller.signal })
    await hold.connect()
    controller.abort()
    await assert.rejects(pending, error => error.code === 'TRONBOX_CANCELLED')
    assert.equal(FakeSocket.instances.at(-1).sent.some(message => message.type === 'cancel'), true)
  })
})
