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
import { CompilerImports } from '@remix-project/core-plugin'
const { html: yo, i18nText } = require('../../../../libs/remix-ui/i18n/dom')
var async = require('async')
var EventManager = require('../lib/events')

var toolTip = require('../app/ui/tooltip')
var globalRegistry = require('../global/registry')
var SourceHighlighter = require('../app/editor/sourceHighlighter')
var GistHandler = require('./gist-handler')

class CmdInterpreterAPI {
  constructor (terminal, localRegistry, blockchain) {
    const self = this
    self.event = new EventManager()
    self.blockchain = blockchain
    self._components = {}
    self._components.registry = localRegistry || globalRegistry
    self._components.terminal = terminal
    self._components.sourceHighlighter = new SourceHighlighter()
    self._components.fileImport = new CompilerImports()
    self._components.gistHandler = new GistHandler()
    self._deps = {
      fileManager: self._components.registry.get('filemanager').api,
      editor: self._components.registry.get('editor').api,
      compilersArtefacts: self._components.registry.get('compilersartefacts').api,
      offsetToLineColumnConverter: self._components.registry.get('offsettolinecolumnconverter').api
    }
    self.commandHelp = {
      'remix.loadgist(id)': 'Load a gist in the file explorer.',
      'remix.loadurl(url)': 'Load the given url in the file explorer. The url can be of type github, swarm, ipfs or raw http',
      'remix.execute(filepath)': 'Run the script specified by file path. If filepath is empty, script currently displayed in the editor is executed.',
      'remix.exeCurrent()': 'Run the script currently displayed in the editor',
      'remix.help()': 'Display this help message'
    }
  }

  log () { arguments[0] != null ? this._components.terminal.commands.html(arguments[0]) : this._components.terminal.commands.html(arguments[1]) }
  loadgist (id, cb) {
    const self = this
    self._components.gistHandler.loadFromGist({ gist: id }, this._deps.fileManager)
    if (cb) cb()
  }

  loadurl (url, cb) {
    const self = this
    let mutationContext
    try {
      // Bind the command before the top-level request and reuse this exact
      // context for every metadata source fetched afterward. Late responses
      // must fail closed instead of materialising in a newly selected branch.
      mutationContext = self._deps.fileManager.captureWorkspaceMutationContext('/')
    } catch (error) {
      toolTip(`Unable to load ${url}: ${error.message || error}`)
      if (cb) cb(error)
      return
    }
    self._components.fileImport.import(url,
      (loadingMsg) => { toolTip(loadingMsg) },
      async (err, content, cleanUrl, type, url) => {
        if (err) {
          toolTip(`Unable to load ${url}: ${err}`)
          if (cb) cb(err)
        } else {
          try {
            await self._deps.fileManager.writeFile(type + '/' + cleanUrl, content, mutationContext)
          } catch (error) {
            toolTip(`Unable to load ${url}: ${error.message || error}`)
            if (cb) cb(error)
            return
          }
          let parsed
          try {
            parsed = JSON.parse(content)
          } catch (e) {
            // Not a metadata JSON file (e.g. a single source) — the file above was
            // already written, so report success once and stop. (Previously the
            // catch only warned and then fell through to an unconditional success
            // cb that also double-fired with the async sources callback below.)
            if (cb) cb()
            return
          }
          if (!parsed || !parsed.sources) { if (cb) cb(); return }
          async.eachOfSeries(parsed.sources, (value, file, callbackSource) => {
            var url = value.urls[0] // @TODO retrieve all other contents ?
            self._components.fileImport.import(url,
              (loadingMsg) => { toolTip(loadingMsg) },
              async (error, content, cleanUrl, type, url) => {
                if (error) {
                  toolTip(`Cannot retrieve the content of ${url}: ${error}`)
                  return callbackSource(`Cannot retrieve the content of ${url}: ${error}`)
                } else {
                  try {
                    await self._deps.fileManager.writeFile(type + '/' + cleanUrl, content, mutationContext)
                    callbackSource()
                  } catch (e) {
                    callbackSource(e.message)
                  }
                }
              })
          }, (error) => {
            if (cb) cb(error)
          })
        }
      })
  }

  exeCurrent (cb) {
    return this.execute(undefined, cb)
  }

  execute (file, cb) {
    const self = this
    const workspace = self._components.terminal._activeWorkspace

    function _execute (content, cb) {
      if (!content) {
        toolTip('no content to execute')
        if (cb) cb()
        return
      }

      self._components.terminal.commands.script.forWorkspace(workspace, content)
    }

    if (typeof file === 'undefined') {
      var content = self._deps.editor.currentContent()
      _execute(content, cb)
      return
    }

    var provider = self._deps.fileManager.fileProviderOf(file)

    if (!provider) {
      toolTip(`provider for path ${file} not found`)
      if (cb) cb()
      return
    }

    provider.get(file, (error, content) => {
      if (error) {
        toolTip(error)
        if (cb) cb()
        return
      }

      _execute(content, cb)
    })
  }

  help (cb) {
    const self = this
    var help = yo`<div></div>`
    for (var k in self.commandHelp) {
      help.appendChild(yo`<div>${k}: ${i18nText(self.commandHelp[k])}</div>`)
      help.appendChild(yo`<br>`)
    }
    self._components.terminal.commands.html(help)
    if (cb) cb()
    return ''
  }
}

module.exports = CmdInterpreterAPI
