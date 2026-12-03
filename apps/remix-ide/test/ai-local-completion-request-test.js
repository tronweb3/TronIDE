'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')

test('QA192 keyless local completion traverses the actual SDK and returns source text', async t => {
  const { complete } = await import('../../../libs/remix-code-reader/src/services/toolsApi.js')
  const requests = []
  const server = http.createServer((req, res) => {
    let text = ''
    req.setEncoding('utf8')
    req.on('data', value => { text += value })
    req.on('end', () => {
      requests.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(text) })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'uint256 answer = 42;' }, finish_reason: 'stop' }] }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const result = await complete({ apiKey: '', aiModelVendor: 'Ollama', model: 'synthetic-local-fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, prefix: 'contract Example {', suffix: '}' })
  assert.equal(result, 'uint256 answer = 42;')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].path, '/v1/chat/completions')
  assert.equal(requests[0].authorization, 'Bearer ollama-local')
  assert.equal(requests[0].body.model, 'synthetic-local-fixture')
  assert.match(requests[0].body.messages[1].content, /<prefix>contract Example/)
  await assert.rejects(complete({ apiKey: '', aiModelVendor: 'Anthropic', model: 'synthetic', prefix: '' }), /AI key is not set/)
  assert.equal(requests.length, 1, 'a missing cloud key must not reach the local endpoint')
})
