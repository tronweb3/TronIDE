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

// Allowing window to be overriden for testing
function QueryParams (_window) {
  if (_window === undefined) _window = window

  this.get = function (url) {
    // Native hashchange events describe a past navigation, not necessarily the
    // current address bar. Preserve their raw values and first '=' semantics.
    var snapshot = typeof url === 'string' && url.length > 0
    var qs = snapshot ? (url.includes('#') ? url.slice(url.indexOf('#') + 1) : '') : _window.location.hash.substr(1)

    if (!snapshot && _window.location.search.length > 0) {
      // use legacy query params instead of hash
      _window.location.hash = _window.location.search.substr(1)
      _window.location.search = ''
    }

    var params = {}
    var parts = qs.split('&')
    for (var x in parts) {
      // Split on the FIRST '=' only so values that themselves contain '=' (urls,
      // base64, etc.) are not truncated. Values are kept RAW (not url-decoded):
      // update() re-serialises params raw, so decoding here would corrupt the
      // round-trip of any value holding an encoded '&'.
      var pair = parts[x]
      var eqIndex = pair.indexOf('=')
      var key = eqIndex === -1 ? pair : pair.substring(0, eqIndex)
      if (key === '') continue
      params[key] = eqIndex === -1 ? undefined : pair.substring(eqIndex + 1)
    }
    return params
  }

  this.update = function (params) {
    var currentParams = this.get()
    var keys = Object.keys(params)
    for (var x in keys) {
      currentParams[keys[x]] = params[keys[x]]
    }
    var queryString = '#'
    var updatedKeys = Object.keys(currentParams)
    for (var y in updatedKeys) {
      queryString += updatedKeys[y] + '=' + currentParams[updatedKeys[y]] + '&'
    }
    _window.location.hash = queryString.slice(0, -1)
  }

  // Remove one-shot parameters without firing hashchange. Deep-link imports
  // are commands, not durable editor state: leaving code/url in the address
  // bar makes a later reload repeat the import and switch workspaces again.
  this.remove = function (keys, expected) {
    var currentParams = this.get()
    // A completed import must not consume a newer source command, including
    // a different command kind or changed remappings. Durable flags may vary.
    if (expected && ['gist', 'code', 'url', 'remaps'].some(key => currentParams[key] !== expected[key])) return false
    ;(Array.isArray(keys) ? keys : [keys]).forEach(function (key) {
      delete currentParams[key]
    })
    var queryString = Object.keys(currentParams).map(function (key) {
      return key + '=' + currentParams[key]
    }).join('&')
    var nextUrl = _window.location.pathname + _window.location.search + (queryString ? '#' + queryString : '')
    if (_window.history && typeof _window.history.replaceState === 'function') {
      _window.history.replaceState(_window.history.state, _window.document && _window.document.title ? _window.document.title : '', nextUrl)
    } else {
      _window.location.hash = queryString
    }
    return true
  }
}

module.exports = QueryParams
