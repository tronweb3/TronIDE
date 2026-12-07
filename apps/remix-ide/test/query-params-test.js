/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use strict'

var test = require('tape')

var QueryParams = require('../src/lib/query-params')

test('queryParams.get', function (t) {
  t.plan(2)

  var fakeWindow = { location: { hash: '#wat=sup&foo=bar', search: '' } }
  var params = new QueryParams(fakeWindow).get()
  t.equal(params.wat, 'sup')
  t.equal(params.foo, 'bar')
})

test('queryParams.update', function (t) {
  t.plan(1)

  var fakeWindow = { location: { hash: '#wat=sup', search: '' } }
  var qp = new QueryParams(fakeWindow)
  qp.update({ foo: 'bar' })
  t.equal(fakeWindow.location.hash, '#wat=sup&foo=bar')
})

test('queryParams.remove consumes one-shot parameters with replaceState', function (t) {
  t.plan(2)
  var replaced = ''
  var fakeWindow = {
    location: { hash: '#code=abc&remaps=def&deployProxy=true&version=builtin', search: '', pathname: '/' },
    document: { title: 'TronIDE' },
    history: { state: { test: true }, replaceState: function (state, title, url) { replaced = url } }
  }
  var qp = new QueryParams(fakeWindow)
  qp.remove(['code', 'remaps'])
  t.equal(replaced, '/#deployProxy=true&version=builtin', 'source payloads are removed without losing durable flags')
  t.equal(fakeWindow.location.hash, '#code=abc&remaps=def&deployProxy=true&version=builtin', 'replaceState does not assign location.hash and trigger hashchange')
})

test('queryParams.get reads native event snapshots without migrating the live location', function (t) {
  var fakeWindow = { location: { hash: '#gist=current', search: '?gist=legacy' } }
  var qp = new QueryParams(fakeWindow)
  t.deepEqual(qp.get('https://example.invalid/#code=YWJj==&url=https%3A%2F%2Fhost%2Fa%3Fx%3D1%26y%3D2&bare'), { code: 'YWJj==', url: 'https%3A%2F%2Fhost%2Fa%3Fx%3D1%26y%3D2', bare: undefined }, 'raw encoded values and padding are not truncated')
  t.deepEqual(qp.get('https://example.invalid/?code=not-a-hash'), {}, 'absent hash is an absent command')
  t.equal(fakeWindow.location.hash, '#gist=current', 'historical read never changes current URL')
  t.equal(fakeWindow.location.search, '?gist=legacy', 'historical read never triggers legacy migration')
  t.end()
})

test('queryParams.remove rejects changed command but retains new durable flags', function (t) {
  var replaced = []
  var fakeWindow = { location: { pathname: '/', search: '', hash: '#code=A&remaps=R&runs=201' }, history: { replaceState: function (_s, _t, url) { replaced.push(url) } } }
  var qp = new QueryParams(fakeWindow)
  for (const expected of [{ code: 'B', remaps: 'R' }, { code: 'A' }, { url: 'A' }, { gist: 'A' }]) {
    t.equal(qp.remove(['code', 'url', 'remaps'], expected), false, 'a different command must survive old cleanup')
  }
  t.deepEqual(replaced, [], 'no replaceState for stale commands')
  t.equal(qp.remove(['code', 'remaps'], { code: 'A', remaps: 'R', runs: '200' }), true)
  t.deepEqual(replaced, ['/#runs=201'], 'current compiler flag retained')
  t.end()
})
