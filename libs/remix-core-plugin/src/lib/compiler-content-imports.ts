/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the Apache License, Version 2.0.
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
import { Plugin } from '@remixproject/engine'
import { RemixURLResolver } from '@remix-project/remix-url-resolver'
// Importing the assertion source must not eagerly load the test runner.
const assertLibCode = require('../../../remix-tests/sol/tests.sol')
const async = require('async')
const { uiError } = require('../../../remix-ui/i18n/messages')

const profile = {
  name: 'contentImport',
  displayName: 'content import',
  version: '0.0.1',
  methods: ['resolve', 'resolveAndSave', 'isExternalUrl']
}

/**
 * Solc calls the import callback with the literal path from the fetched
 * source. GitHub Solidity files commonly use relative imports (`./IERC20`),
 * but the callback has no parent URL to resolve against. Convert only those
 * relative GitHub imports to explicit blob URLs while the parent URL is still
 * known. This keeps arbitrary URLs untouched and lets the normal allowlist,
 * resolver cache, and workspace dependency boundary handle every follow-up
 * request.
 */
function absolutizeGithubImports (content: any, sourceUrl: string): any {
  if (typeof content !== 'string' || typeof sourceUrl !== 'string') return content

  let parsed: URL
  try { parsed = new URL(sourceUrl) } catch (error) { return content }
  if (parsed.hostname === 'gist.github.com' && /^\/[^/]+\/[^/]+\/raw\//.test(parsed.pathname)) parsed.hostname = 'gist.githubusercontent.com'
  const raw = ['raw.githubusercontent.com', 'gist.githubusercontent.com'].includes(parsed.hostname)
  if (!raw && parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return content

  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 3) return content
  const owner = segments[0]
  const repository = segments[1]
  let reference = 'master'
  let fileStart = 2
  if (segments[2] === 'blob' && segments.length >= 5) {
    reference = segments[3]
    fileStart = 4
  }
  const filePath = segments.slice(fileStart).join('/')
  if (!filePath) return content

  const parentUrl = raw ? parsed.href : `https://github.com/${owner}/${repository}/blob/${reference}/${filePath}`
  const baseUrl = parentUrl.slice(0, parentUrl.lastIndexOf('/') + 1)
  // Scan outside comments/strings before recognizing a complete directive.
  // Merely allowing newlines in the old prefix also rewrites import-looking
  // text in literals and can cross a semicolon into an unrelated statement.
  const trivia = String.raw`(?:\s|//[^\r\n\v\f\u0085\u2028\u2029]*|/\*[\s\S]*?\*/)`
  const ws = `${trivia}*`
  const gap = `${trivia}+`
  const identifier = String.raw`[A-Za-z_$][\w$]*`
  const alias = `${identifier}(?:${gap}as${gap}${identifier})?`
  const named = `\\{${ws}${alias}(?:${ws},${ws}${alias})*${ws}\\}${ws}from${ws}`
  const namespace = `\\*${ws}as${gap}${identifier}${gap}from${ws}`
  const relative = String.raw`(["'])(\.\.?/[^"'\\\r\n]+)\2`
  const directives = [
    new RegExp(`(import${ws})${relative}(${ws}(?:as${gap}${identifier})?${ws};)`, 'y'),
    new RegExp(`(import${ws}(?:${named}|${namespace}))${relative}(${ws};)`, 'y')
  ]
  const tokens = /\/\/[^\r\n\v\f\u0085\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]?|[^"\\])*(?:"|$)|'(?:\\[\s\S]?|[^'\\])*(?:'|$)|[\w$]+/g
  let output = ''
  let copied = 0
  let token: RegExpExecArray | null
  while ((token = tokens.exec(content))) {
    if (token[0] !== 'import') continue
    let directive: RegExpExecArray | null = null
    for (const pattern of directives) {
      pattern.lastIndex = token.index
      directive = pattern.exec(content)
      if (directive) break
    }
    if (!directive) continue
    const [match, prefix, quote, relativePath, suffix] = directive
    try {
      output += content.slice(copied, token.index) + prefix + quote + new URL(relativePath, baseUrl).href + quote + suffix
      copied = token.index + match.length
      tokens.lastIndex = copied
    } catch (error) { /* Leave an unresolvable path unchanged for solc. */ }
  }
  return output + content.slice(copied)
}

export class CompilerImports extends Plugin {
  previouslyHandled: {}
  urlResolver: any
  constructor () {
    super(profile)
    this.urlResolver = new RemixURLResolver('https:', {
      allowedHttpHosts: ['github.com', 'www.github.com', 'raw.githubusercontent.com', 'gist.github.com', 'gist.githubusercontent.com'],
      maxBytes: 2 * 1024 * 1024
    })
    this.previouslyHandled = {} // cache import so we don't make the request at each compilation.
  }

  isRelativeImport (url) {
    return /^([^/]+)/.exec(url)
  }

  isExternalUrl (url) {
    const handlers = this.urlResolver.getHandlers()
    return handlers.some(handler => handler.match(url))
  }

  /**
    * resolve the content of @arg url. This only resolves external URLs.
    *
    * @param {String} url  - external URL of the content. can be basically anything like raw HTTP, ipfs URL, github address etc...
    * @returns {Promise} - { content, cleanUrl, type, url }
    */
  resolve (url) {
    return new Promise((resolve, reject) => {
      this.import(url, null, (error, content, cleanUrl, type, url) => {
        if (error) return reject(error)
        resolve({ content, cleanUrl, type, url })
      }, null)
    })
  }

  async import (url, force, loadingCb, cb) {
    if (typeof force !== 'boolean') {
      const temp = loadingCb
      loadingCb = force
      cb = temp
      force = false
    }
    if (!loadingCb) loadingCb = () => {}
    if (!cb) cb = () => {}

    var self = this
    if (force) delete this.previouslyHandled[url]
    var imported = this.previouslyHandled[url]
    if (imported) {
      return cb(null, imported.content, imported.cleanUrl, imported.type, url)
    }

    let resolved
    try {
      // Compilation imports are fetched anonymously: the resolver's github
      // handler hits raw.githubusercontent.com with no credentials, so no
      // token (Settings PAT or the in-memory connect token) is wired in here.
      // The Settings PAT only backs gist load/publish fallbacks elsewhere.
      resolved = await this.urlResolver.resolve(url)
      console.log(resolved)
      const { cleanUrl, type } = resolved
      const content = absolutizeGithubImports(resolved.content, url)
      self.previouslyHandled[url] = {
        content,
        cleanUrl,
        type
      }
      cb(null, content, cleanUrl, type, url)
    } catch (e) {
      console.log(e)
      // Policy, size, redirect and encoding refusals are not missing files.
      // Keep their reason (and owned metadata) for the compiler's diagnostic.
      return cb(e instanceof Error ? e : new Error(String(e)))
    }
  }

  async importExternal (url, targetPath, cb) {
    let provider
    let mutationContext
    let reviewContext
    try {
      // Resolve and bind the destination provider before starting the network
      // import. WorkspaceFileProvider generations change on checkout/workspace
      // switch, so the same context can reject a late dependency write.
      provider = await this.call('fileManager', 'getProviderOf', null)
      reviewContext = await this.call('fileManager', 'getReviewMode')
      if (provider && typeof provider.captureMutationContext === 'function') {
        mutationContext = await provider.captureMutationContext()
      }
    } catch (error) {
      // Preserve compilation when no writable provider is available. The
      // dependency can still be returned to solc; it simply must not be cached
      // without a bound mutation context.
      console.debug('[contentImport] could not bind dependency cache write', error)
      provider = null
      mutationContext = undefined
    }

    this.import(url,
      // TODO: handle this event
      (loadingMsg) => { this.emit('message', loadingMsg) },
      async (error, content, cleanUrl, type, url) => {
        if (error) return cb(error)
        try {
          if (reviewContext?.enabled) {
            const currentReview = await this.call('fileManager', 'getReviewMode')
            const currentProvider = await this.call('fileManager', 'getProviderOf', null)
            if (currentProvider !== provider || currentReview.enabled !== true || currentReview.workspace !== reviewContext.workspace || currentReview.generation !== reviewContext.generation) return cb(uiError('The workspace changed before the imported dependency could be read.'))
            // Compile directly from the resolver's in-memory source. Review
            // must not write a .deps cache merely to perform a read-only build.
            return cb(null, content)
          }
          // FileManager strips the virtual `browser/` provider prefix before
          // workspace writes. Do the same for this direct-provider path.
          const path = String(targetPath || type + '/' + cleanUrl).replace(/^\/?browser(?:\/|$)/, '')
          if (provider) {
            const accepted = provider.addExternal('.deps/' + path, content, url, mutationContext)
            if (accepted === false) return cb(new Error('The workspace changed before the imported dependency could be written.'))
          }
        } catch (err) {
          return cb(err)
        }
        cb(null, content)
      }, null)
  }

  /**
    * import the content of @arg url.
    * first look in the browser localstorage (browser explorer) or locahost explorer. if the url start with `browser/*` or  `localhost/*`
    * then check if the @arg url is located in the localhost, in the node_modules or installed_contracts folder
    * then check if the @arg url match any external url
    *
    * @param {String} url - URL of the content. can be basically anything like file located in the browser explorer, in the localhost explorer, raw HTTP, github address etc...
    * @param {String} targetPath - (optional) internal path where the content should be saved to
    * @returns {Promise} - string content
    */
  resolveAndSave (url, targetPath) {
    return new Promise((resolve, reject) => {
      if (url.indexOf('remix_tests.sol') !== -1) resolve(assertLibCode)
      this.call('fileManager', 'getProviderOf', url).then((provider) => {
        if (provider) {
          if (provider.type === 'localhost' && !provider.isConnected()) {
            return reject(new Error(`file provider ${provider.type} not available while trying to resolve ${url}`))
          }
          provider.exists(url).then(exist => {
            /*
              if the path is absolute and the file does not exist, we can stop here
              Doesn't make sense to try to resolve "localhost/node_modules/localhost/node_modules/<path>" and we'll end in an infinite loop.
            */
            if (!exist && url.startsWith('browser/')) return reject(new Error(`not found ${url}`))
            if (!exist && url.startsWith('localhost/')) return reject(new Error(`not found ${url}`))

            if (exist) {
              return provider.get(url, (error, content) => {
                if (error) return reject(error)
                resolve(content)
              })
            }

            // try to resolve localhost modules (aka truffle imports) - e.g from the node_modules folder
            this.call('fileManager', 'getProviderByName', 'localhost').then((localhostProvider) => {
              if (localhostProvider.isConnected()) {
                var splitted = /([^/]+)\/(.*)$/g.exec(url)
                // Preserve the exact successful resolution, not a guessed
                // node_modules fallback when freshness is checked later.
                const epoch = localhostProvider.captureCompilationSourceContext()
                const candidates = [
                  'localhost/installed_contracts/' + url,
                  ...(splitted ? ['localhost/installed_contracts/' + splitted[1] + '/contracts/' + splitted[2]] : []),
                  'localhost/node_modules/' + url,
                  ...(splitted ? ['localhost/node_modules/' + splitted[1] + '/contracts/' + splitted[2]] : [])
                ]
                return async.tryEach(candidates.map(path => (cb) => {
                  this.resolveAndSave(path, null).then(content => cb(null, { content, path })).catch(error => cb(error.message))
                }),
                (error, result) => {
                  if (error) {
                    return this.importExternal(url, targetPath, (error, content) => {
                      if (error) return reject(error)
                      resolve(content)
                    })
                  }
                  try {
                    localhostProvider.recordCompilationSource(url, result.path, epoch)
                    resolve(result.content)
                  } catch (error) { reject(error) }
                })
              }
              this.importExternal(url, targetPath, (error, content) => {
                if (error) return reject(error)
                resolve(content)
              })
            })
          }).catch(error => {
            return reject(error)
          })
        }
      }).catch(() => {
        // fallback to just resolving the file, it won't be saved in file manager
        return this.importExternal(url, targetPath, (error, content) => {
          if (error) return reject(error)
          resolve(content)
        })
      })
    })
  }
}
