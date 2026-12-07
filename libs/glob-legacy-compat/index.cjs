'use strict'
// Keep older build tools' callable CommonJS API. All filesystem traversal and
// ignore matching are performed by the pinned upstream implementation.
const modern = require('glob')

function results (paths, pattern, options) {
  if (!paths.length && options.nonull) return [pattern]
  return options.nosort ? paths : paths.sort((a, b) => a.localeCompare(b, 'en'))
}

function sync (pattern, options = {}) {
  return results(modern.globSync(pattern, options), pattern, options)
}

function glob (pattern, options, callback) {
  if (typeof options === 'function') { callback = options; options = {} }
  options ||= {}
  if (options.sync) return sync(pattern, options)
  const promise = modern.glob(pattern, options).then(paths => results(paths, pattern, options))
  if (!callback) return promise
  promise.then(paths => callback(null, paths), error => callback(error))
}

module.exports = Object.assign(glob, modern, {
  glob, sync, hasMagic: (pattern, options) => modern.hasMagic(pattern, { magicalBraces: true, ...options })
})
