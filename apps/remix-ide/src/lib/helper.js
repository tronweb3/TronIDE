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

const ethJSUtil = require('@tvmjs/util')
const { keccak256 } = require('js-sha3')
const remixLib = require('@remix-project/remix-lib')

module.exports = {
  shortenAddress: function (address, etherBalance) {
    address = remixLib.util.addressToBase58(address)
    var len = address.length
    return address.slice(0, 5) + '...' + address.slice(len - 5, len) + (etherBalance ? ' (' + etherBalance.toString() + ' trx)' : '')
  },
  addressToString: function (address) {
    if (!address) return null
    if (typeof address !== 'string') {
      address = address.toString('hex')
    }
    if (address.indexOf('0x') === -1) {
      address = '0x' + address
    }
    return ethJSUtil.toChecksumAddress(address)
  },
  shortenHexData: function (data) {
    if (!data) return ''
    if (data.length < 5) return data
    var len = data.length
    return data.slice(0, 5) + '...' + data.slice(len - 5, len)
  },
  createNonClashingNameWithPrefix (name, fileProvider, prefix, cb) {
    if (!name) name = 'Undefined'
    var counter = ''
    var ext = 'sol'
    var reg = /(.*)\.([^.]+)/g
    var split = reg.exec(name)
    if (split) {
      name = split[1]
      ext = split[2]
    }
    const candidate = () => name + counter + prefix + '.' + ext
    const findAvailableName = async () => {
      while (await fileProvider.exists(candidate())) counter = (counter | 0) + 1
      return candidate()
    }

    findAvailableName()
      .then((availableName) => cb(null, availableName))
      .catch((error) => cb(error, candidate()))
  },
  createNonClashingName (name, fileProvider, cb) {
    this.createNonClashingNameWithPrefix(name, fileProvider, '', cb)
  },
  async createNonClashingNameAsync (name, fileManager, prefix = '') {
    if (!name) name = 'Undefined'
    let counter = ''
    let ext = 'sol'
    const reg = /(.*)\.([^.]+)/g
    const split = reg.exec(name)
    if (split) {
      name = split[1]
      ext = split[2]
    }
    let exist = true

    do {
      const isDuplicate = await fileManager.exists(name + counter + prefix + '.' + ext)

      if (isDuplicate) counter = (counter | 0) + 1
      else exist = false
    } while (exist)

    return name + counter + prefix + '.' + ext
  },
  async createNonClashingDirNameAsync (name, fileManager) {
    if (!name) name = 'Undefined'
    let counter = ''
    let exist = true

    do {
      const isDuplicate = await fileManager.exists(name + counter)

      if (isDuplicate) counter = (counter | 0) + 1
      else exist = false
    } while (exist)

    return name + counter
  },
  checkSpecialChars (name) {
    return name.match(/[:*?"<>\\'|]/) != null
  },
  checkSlash (name) {
    return name.match(/\//) != null
  },
  isHexadecimal (value) {
    return /^[0-9a-fA-F]+$/.test(value) && (value.length % 2 === 0)
  },
  is0XPrefixed (value) {
    return value.substr(0, 2) === '0x'
  },
  isNumeric (value) {
    return /^\+?(0|[1-9]\d*)$/.test(value)
  },
  isValidHash (hash) { // 0x prefixed, hexadecimal, 64digit
    const hexValue = hash.slice(2, hash.length)
    return this.is0XPrefixed(hash) && /^[0-9a-fA-F]{64}$/.test(hexValue)
  },
  removeTrailingSlashes (text) {
    // Remove single or consecutive trailing slashes
    return text.replace(/\/+$/g, '')
  },
  removeMultipleSlashes (text) {
    // Replace consecutive slashes with '/'
    return text.replace(/\/+/g, '/')
  },
  find: find,
  getPathIcon (path) {
    return path.endsWith('.txt')
      ? 'far fa-file-alt' : path.endsWith('.md')
        ? 'far fa-file-alt' : path.endsWith('.sol')
          ? 'fak fa-solidity-mono' : path.endsWith('.js')
            ? 'fab fa-js' : path.endsWith('.json')
              ? 'fas fa-brackets-curly' : path.endsWith('.vy')
                ? 'fak fa-vyper-mono' : path.endsWith('.lex')
                  ? 'fak fa-lexon' : path.endsWith('.contract')
                    ? 'fab fa-ethereum' : 'far fa-file'
  },
  joinPath (...paths) {
    paths = paths.filter((value) => value !== '').map((path) => path.replace(/^\/|\/$/g, '')) // remove first and last slash)
    if (paths.length === 1) return paths[0]
    return paths.join('/')
  },
  extractNameFromKey (key) {
    const keyPath = key.split('/')

    return keyPath[keyPath.length - 1]
  },
  hashPersonalMessage (message) {
    // signMessageV2 prefixes the UTF-8 byte length, not a fixed 32-byte hash.
    message = Buffer.from(message)
    const TRX_MESSAGE_HEADER = '\x19TRON Signed Message:\n' + message.length
    const prefix = Buffer.from(TRX_MESSAGE_HEADER, 'utf-8')
    // @tvmjs/util dropped the keccak() helper (only KECCAK256_* constants
    // remain), which broke Sign message with "ethJSUtil.keccak is not a
    // function" (TC-WAL-014). js-sha3 produces the identical digest.
    return Buffer.from(keccak256.arrayBuffer(Buffer.concat([prefix, Buffer.from(message)])))
  }
}

function findDeep (object, fn, found = { break: false, value: undefined }, seen = new WeakSet()) {
  if (typeof object !== 'object' || object === null) return
  // Guard against circular references (logged tx/receipt/provider objects can
  // hold back-pointers) — otherwise this recursion overflows the stack / hangs.
  if (seen.has(object)) return
  seen.add(object)
  for (var i in object) {
    if (found.break) break
    var el = object[i]
    if (el && el.innerText !== undefined && el.innerText !== null) el = el.innerText
    if (fn(el, i, object)) {
      found.value = el
      found.break = true
      break
    } else {
      findDeep(el, fn, found, seen)
    }
  }
  return found.value
}

function find (args, query) {
  query = String(query || '').trim()
  const variants = [query]
  if (/^(?:T[1-9A-HJ-NP-Za-km-z]{33}|(?:0x|41)[\da-fA-F]{40})$/.test(query)) {
    try {
      const hex = remixLib.util.addressToHex(query)
      variants.push(hex, hex.replace(/^0x/, '41'), remixLib.util.addressToBase58(hex))
    } catch (_) { /* Invalid Base58 checksums remain literal searches. */ }
  }
  var isMatch = !!findDeep(args, function check (value, key) {
    if (value === undefined || value === null) return false
    if (typeof value === 'function') return false
    if (typeof value === 'object') return false
    return variants.some(variant => /^(?:0x|41)[\da-fA-F]+$/.test(variant)
      ? String(value).toLowerCase().includes(variant.toLowerCase())
      : String(value).includes(variant))
  })
  return isMatch
}
