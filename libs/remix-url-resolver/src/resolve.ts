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

// eslint-disable-next-line no-unused-vars
import axios from 'axios'
import { BzzNode as Bzz } from '@erebos/bzz-node'

export interface Imported {
  content: string;
  cleanUrl: string;
  type: string;
}

interface PreviouslyHandledImports {
  [filePath: string]: Imported
}

interface Handler {
  type: string;
  match(url: string): any;
  handle(match: any): any;
}

interface HandlerResponse {
  content: any;
  cleanUrl: string
}

export class RemixURLResolver {
  private previouslyHandled: PreviouslyHandledImports
  protocol: string
  private importPolicy?: { allowedHttpHosts: string[]; maxBytes: number }

  constructor (protocol = 'http:', importPolicy?: { allowedHttpHosts: string[]; maxBytes: number }) {
    this.importPolicy = importPolicy
    this.previouslyHandled = {}
    this.protocol = protocol
  }

  // The IDE opts into bounded anonymous fetches. Other library consumers keep
  // their existing transport contract. Approved GitHub/Gist raw URLs and npm
  // version resolution need redirects. Requests remain anonymous; validate the
  // final destination before consuming bytes (not a per-hop browser precheck).
  async fetchContent (url: string, npmVersionRedirect = false): Promise<string> {
    if (!this.importPolicy) return (await axios.get(url)).data
    const requestUrl = new URL(url)
    const githubRedirect = this.isApprovedHttpUrl(requestUrl)
    // Gist's HTML host redirects raw paths without CORS headers. Use its
    // equivalent raw-content host directly; browser redirect mode cannot fix
    // that first-hop CORS failure. Keep the exact path, query and revision.
    if (githubRedirect && requestUrl.hostname === 'gist.github.com' && /^\/[^/]+\/[^/]+\/raw\//.test(requestUrl.pathname)) {
      requestUrl.hostname = 'gist.githubusercontent.com'
    }
    const followRedirect = npmVersionRedirect || githubRedirect
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30000)
    try {
      const response = await fetch(requestUrl.href, { credentials: 'omit', redirect: followRedirect ? 'follow' : 'error', referrerPolicy: 'no-referrer', signal: controller.signal })
      if (followRedirect) {
        const destination = new URL(response.url || requestUrl.href)
        const approved = npmVersionRedirect
          ? destination.origin === 'https://unpkg.com' && !destination.username && !destination.password
          : this.isApprovedHttpUrl(destination)
        if (!approved) {
          await response.body?.cancel().catch(() => {})
          throw new Error(npmVersionRedirect
            ? 'Compiler npm redirect must resolve to the approved unpkg HTTPS origin.'
            : 'Compiler redirect must resolve to an approved GitHub HTTPS host.')
        }
      }
      if (!response.ok) throw new Error(`Import request failed (${response.status}).`)
      const limit = this.importPolicy.maxBytes
      if (Number(response.headers.get('content-length') || 0) > limit) throw new Error(`Import exceeds ${limit} bytes.`)
      if (!response.body) throw new Error('Import response has no readable body.')
      const reader = response.body.getReader()
      let decoder = new TextDecoder('utf-8', { fatal: true })
      // Preserve the former browser transport's explicitly declared Latin-1
      // family. Unknown/other labels retain UTF-8, never a guessed fallback.
      const parameters = /(?:^|;)\s*([^=;\s]+)\s*=\s*(?:"((?:\\[\s\S]?|[^"\\])*)(?:"|$)|([^;\s]*))/g
      for (const parameter of (response.headers.get('content-type') || '').matchAll(parameters)) {
        if (parameter[1].toLowerCase() !== 'charset') continue
        const label = parameter[2] === undefined ? parameter[3] : parameter[2].replace(/\\(.)/g, '$1')
        try {
          const declared = new TextDecoder(label, { fatal: true })
          if (declared.encoding === 'windows-1252') decoder = declared
        } catch (_) { /* Invalid labels keep the existing UTF-8 default. */ }
        break
      }
      let prefixChecked = decoder.encoding !== 'windows-1252'
      const prefix: number[] = []
      const decode = (chunk = new Uint8Array(0), stream = false) => {
        try {
          if (!prefixChecked) {
            let offset = 0
            while (prefix.length < 3 && offset < chunk.length) prefix.push(chunk[offset++])
            if (prefix.length < 3 && stream) return ''
            prefixChecked = true
            // A split UTF-8 BOM overrides the header, as in the former XHR path.
            if (prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf) decoder = new TextDecoder('utf-8', { fatal: true })
            return decoder.decode(new Uint8Array(prefix), { stream: true }) + decoder.decode(chunk.subarray(offset), { stream })
          }
          return decoder.decode(chunk, { stream })
        } catch (_) {
          // Never guess a legacy encoding or silently substitute source bytes.
          // Catch only decoding failures, not a failed network/stream read.
          throw new Error('Import source is not valid UTF-8 encoded data. Convert the file to UTF-8 and retry.')
        }
      }
      let bytes = 0
      let content = ''
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > limit) throw new Error(`Import exceeds ${limit} bytes.`)
          content += decode(chunk.value, true)
        }
        return content + decode()
      } finally { await reader.cancel().catch(() => {}) }
    } finally { clearTimeout(timer); controller.abort() }
  }

  private isApprovedHttpUrl (url: URL): boolean {
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      !!this.importPolicy?.allowedHttpHosts.includes(url.hostname)
  }

  /**
  * Handle an import statement based on github
  * @param root The root of the github import statement
  * @param filePath path of the file in github
  */
  async handleGithubCall (root: string, filePath: string): Promise<HandlerResponse> {
    const regex = filePath.match(/blob\/([^/]+)\/(.*)/)
    let reference = 'master'
    if (regex) {
      // if we have /blob/master/+path we extract the branch name "master" and add it as a parameter to the github api
      // the ref can be branch name, tag, commit id
      reference = regex[1]
      filePath = filePath.replace(`blob/${reference}/`, '')
    }
    // eslint-disable-next-line no-useless-catch
    try {
      const req: string = `https://raw.githubusercontent.com/${root}/${reference}/${filePath}`
      const content = await this.fetchContent(req)
      return { content, cleanUrl: root + '/' + filePath }
    } catch (e) {
      throw e
    }
  }

  /**
  * Handle an import statement based on http
  * @param url The url of the import statement
  * @param cleanUrl
  */
  async handleHttp (url: string, cleanUrl: string): Promise<HandlerResponse> {
    // eslint-disable-next-line no-useless-catch
    try {
      const content = await this.fetchContent(url)
      return { content, cleanUrl }
    } catch (e) {
      throw e
    }
  }

  /**
  * Handle an import statement based on https
  * @param url The url of the import statement
  * @param cleanUrl
  */
  async handleHttps (url: string, cleanUrl: string): Promise<HandlerResponse> {
    // eslint-disable-next-line no-useless-catch
    try {
      const content = await this.fetchContent(url)
      return { content, cleanUrl }
    } catch (e) {
      throw e
    }
  }

  async handleSwarm (url: string, cleanUrl: string): Promise<HandlerResponse> {
    // eslint-disable-next-line no-useless-catch
    try {
      const bzz = new Bzz({ url: this.protocol + '//swarm-gateways.net' })
      const url = bzz.getDownloadURL(cleanUrl, { mode: 'raw' })
      const content = await this.fetchContent(url)
      return { content, cleanUrl }
    } catch (e) {
      throw e
    }
  }

  /**
  * Handle an import statement based on IPFS
  * @param url The url of the IPFS import statement
  */
  async handleIPFS (url: string): Promise<HandlerResponse> {
    // replace ipfs:// with /ipfs/
    url = url.replace(/^ipfs:\/\/?/, 'ipfs/')
    // eslint-disable-next-line no-useless-catch
    try {
      const req = 'https://jqgt.remixproject.org/' + url
      // If you don't find greeter.sol on ipfs gateway use local
      // const req = 'http://localhost:8080/' + url
      const content = await this.fetchContent(req)
      return { content, cleanUrl: url }
    } catch (e) {
      throw e
    }
  }

  /**
  * Handle an import statement based on NPM
  * @param url The url of the NPM import statement
  */
  async handleNpmImport (url: string): Promise<HandlerResponse> {
    // eslint-disable-next-line no-useless-catch
    try {
      const req = 'https://unpkg.com/' + url
      const content = await this.fetchContent(req, true)
      return { content, cleanUrl: url }
    } catch (e) {
      throw e
    }
  }

  getHandlers (): Handler[] {
    return [
      {
        type: 'github',
        match: (url) => { return /^(https?:\/\/)?(www\.)?github\.com\/([^/]*\/[^/]*)\/(.*)/.exec(url) },
        handle: (match) => this.handleGithubCall(match[3], match[4])
      },
      {
        type: 'http',
        match: (url) => { return /^(http?:\/\/?(.*))$/.exec(url) },
        handle: (match) => this.handleHttp(match[1], match[2])
      },
      {
        type: 'https',
        match: (url) => { return /^(https?:\/\/?(.*))$/.exec(url) },
        handle: (match) => this.handleHttps(match[1], match[2])
      },
      {
        type: 'swarm',
        match: (url) => { return /^(bzz-raw?:\/\/?(.*))$/.exec(url) },
        handle: (match) => this.handleSwarm(match[1], match[2])
      },
      {
        type: 'ipfs',
        match: (url) => { return /^(ipfs:\/\/?.+)/.exec(url) },
        handle: (match) => this.handleIPFS(match[1])
      },
      {
        type: 'npm',
        match: (url) => { return /^[^/][^\n"?:*<>|]*$/g.exec(url) }, // match a typical relative path
        handle: (match) => this.handleNpmImport(match[0])
      }
    ]
  }

  public async resolve (filePath: string, customHandlers?: Handler[]): Promise<Imported> {
    if (this.importPolicy && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(filePath) && !/^(ipfs|bzz-raw):/i.test(filePath)) {
      let url: URL
      try { url = new URL(filePath) } catch (_) { throw new Error('Invalid compiler import URL.') }
      if (!this.isApprovedHttpUrl(url)) throw new Error('Compiler URL imports require an approved GitHub HTTPS host.')
    }
    let imported: Imported = this.previouslyHandled[filePath]
    if (imported) {
      return imported
    }
    const builtinHandlers: Handler[] = this.getHandlers()
    const handlers: Handler[] = customHandlers ? [...builtinHandlers, ...customHandlers] : [...builtinHandlers]
    const matchedHandler = handlers.filter(handler => handler.match(filePath))
    const handler: Handler = matchedHandler[0]
    if (!handler) throw new Error('Unsupported compiler import.')
    const match = handler.match(filePath)
    const { content, cleanUrl } = await handler.handle(match)
    imported = {
      content,
      cleanUrl: cleanUrl || filePath,
      type: handler.type
    }
    this.previouslyHandled[filePath] = imported
    return imported
  }
}
