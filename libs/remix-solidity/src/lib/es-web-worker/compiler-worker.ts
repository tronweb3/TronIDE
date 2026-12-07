/*
 * Copyright 2022 [TronIDE]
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

import solcWrapper from 'solc/wrapper'
import { assertAllowedCompilerURL } from '../../compiler/compiler-utils'
import { CompilerInput, MessageToWorker } from '../../compiler/types'
let compileJSON: ((input: CompilerInput) => string) | null = null
const missingInputs: string[] = []
type SoljsonModule = { cwrap: (...args: unknown[]) => unknown }
const workerScope = self as unknown as typeof globalThis & { importScripts: (...urls: string[]) => void; Module?: unknown }

const isSoljsonModule = (value: unknown): value is SoljsonModule => {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { cwrap?: unknown }
  return typeof candidate.cwrap === 'function'
}

const normalizeHash = (hash: string) => String(hash || '').replace(/^0x/i, '').toLowerCase()

async function importCompilerScript (url: string, integrity?: string): Promise<unknown> {
  const parsedURL = new URL(url, workerScope.location.href)
  const isBundledCompiler = parsedURL.origin === workerScope.location.origin && /\/assets\/js\/soljson\.js$/.test(parsedURL.pathname)
  if (!integrity && !isBundledCompiler) {
    // importScripts() method synchronously imports scripts into the worker.
    workerScope.importScripts(url)
    return workerScope.Module
  }
  if (typeof fetch !== 'function') {
    throw new Error('This browser cannot download the compiler source')
  }
  if (integrity && (!workerScope.crypto || !workerScope.crypto.subtle)) {
    throw new Error('This browser cannot verify the compiler integrity hash')
  }
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Compiler download failed with HTTP ${response.status}`)
  const bytes = await response.arrayBuffer()
  if (integrity) {
    const digest = await workerScope.crypto.subtle.digest('SHA-256', bytes)
    const actual = Array.from(new Uint8Array(digest)).map((value) => value.toString(16).padStart(2, '0')).join('')
    if (actual !== normalizeHash(integrity)) throw new Error('Compiler integrity hash mismatch')
  }
  // Execute the bundled same-origin fallback through the same asynchronous
  // path as verified remote builds. A large synchronous importScripts() can
  // fail or stall under the deployed worker CSP, leaving the automatic
  // fallback selected but unusable. The worker policy permits unsafe-eval for
  // Emscripten soljson; indirect eval preserves global-script semantics
  // (notably the global Module variable) without requiring blob: in script-src.
  const source = new TextDecoder().decode(bytes)
  // Strict legacy builds keep `var Module` local to eval. Return it from the
  // same evaluation instead of assuming every compiler exports self.Module.
  // eslint-disable-next-line no-eval
  return workerScope.eval(source + '\n;typeof Module === "undefined" ? undefined : Module;')
}

self.addEventListener('message', (e) => {
  const data: MessageToWorker = e.data
  switch (data.cmd) {
    case 'loadVersion':
    {
      // Loading and integrity verification are asynchronous. Keep the worker
      // compile handler disabled until the whole operation has succeeded.
      const loadCompiler = async () => {
        try {
          if (typeof data.data !== 'string') throw new Error('Invalid compiler URL payload')
          const validatedCompilerURL = assertAllowedCompilerURL(data.data)
          const soljson = await importCompilerScript(validatedCompilerURL, data.integrity)
          if (!isSoljsonModule(soljson)) {
            throw new Error('Solidity compiler initialised without cwrap')
          }
          const compiler = solcWrapper(soljson)
          compileJSON = (input) => {
            try {
              const missingInputsCallback = (path) => {
                missingInputs.push(path)
                return { error: 'Deferred import' }
              }
              return compiler.compile(input, { import: missingInputsCallback })
            } catch (exception) {
              return JSON.stringify({ error: 'Uncaught JavaScript exception:\n' + exception })
            }
          }
          self.postMessage({
            cmd: 'versionLoaded',
            data: compiler.version()
          })
        } catch (error) {
          compileJSON = null
          self.postMessage({
            cmd: 'loadFailed',
            error: error && error.message ? error.message : String(error)
          })
        }
      }
      loadCompiler().catch(() => {})
      break
    }

    case 'compile':
      missingInputs.length = 0
      if (data.input && compileJSON) {
        self.postMessage({
          cmd: 'compiled',
          job: data.job,
          data: compileJSON(data.input),
          missingInputs: missingInputs
        })
      }
      break
  }
}, false)
