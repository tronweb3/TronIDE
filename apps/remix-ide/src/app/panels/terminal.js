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

/* global Node, requestAnimationFrame */
import { Plugin } from '@remixproject/engine'
import * as packageJson from '../../../../../package.json'
import DOMPurify from 'dompurify'

const { html: yo, i18nText, bindAttribute } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage, t } = require('../../../../../libs/remix-ui/i18n')
var javascriptserialize = require('javascript-serialize')
var jsbeautify = require('js-beautify')
var type = require('component-type')
var vm = require('vm')
var EventManager = require('../../lib/events')
const { prepareTerminalScript } = require('../../lib/terminal-script')
const { captureWorkspaceOutputId, renameWorkspaceOutputScope, resolveWorkspaceOutput } = require('../lib/workspace-output-scopes')

var CommandInterpreterAPI = require('../../lib/cmdInterpreterAPI')
var AutoCompletePopup = require('../ui/auto-complete-popup')
var TxLogger = require('../../app/ui/txLogger')
const { find: matchesSearch } = require('../../lib/helper')

var csjs = require('csjs-inject')

var css = require('./styles/terminal-styles')

var KONSOLES = []

function register (api) { KONSOLES.push(api) }

function createPreWrappedTextNode (text) {
  const el = document.createElement('span')
  el.textContent = text
  el.style.whiteSpace = 'pre-wrap'
  return el
}

var ghostbar = yo`<div class=${css.ghostbar} bg-secondary></div>`

const TERMINAL_ALLOWED_LINK_PROTOCOLS = ['http:', 'https:', 'mailto:']
const PLUGIN_TERMINAL_LOG_TYPES = new Set(['html', 'log', 'info', 'warn', 'error'])
const TERMINAL_GLOBAL_WORKSPACE = '__global__'
// File Panel's transient sentinel is normalized through trim() before use.
const NO_WORKSPACE = '- none -'
const WORKSPACE_SYNC_DELAYS_MS = [0, 100, 500, 1500, 4000]

function assertSafePluginTerminalMessage (message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) ||
    !PLUGIN_TERMINAL_LOG_TYPES.has(message.type)) {
    throw new Error('Plugins may write only display messages to the terminal.')
  }
  return message
}

function sanitizeTerminalLinks (el) {
  el.querySelectorAll('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href')
    try {
      const parsed = new URL(href, window.location.href)
      if (!TERMINAL_ALLOWED_LINK_PROTOCOLS.includes(parsed.protocol)) {
        anchor.removeAttribute('href')
      }
    } catch (e) {
      anchor.removeAttribute('href')
    }
  })
}

const profile = {
  displayName: 'Terminal',
  name: 'terminal',
  methods: ['log'],
  events: [],
  description: ' - ',
  version: packageJson.version
}

class Terminal extends Plugin {
  constructor (opts, api) {
    super(profile)
    var self = this
    self.event = new EventManager()
    self.blockchain = opts.blockchain
    self._api = api
    self._opts = opts
    self.data = {
      lineLength: opts.lineLength || 80, // ????
      session: [],
      activeFilters: { commands: {}, input: '' },
      filterFns: {}
    }
    self._view = { el: null, bar: null, input: null, term: null, journal: null, cli: null }
    self._components = {}
    self._components.cmdInterpreter = new CommandInterpreterAPI(this, null, self.blockchain)
    self._components.autoCompletePopup = new AutoCompletePopup(self._opts)
    self._components.autoCompletePopup.event.register('handleSelect', function (input) {
      const textList = self._view.input.innerText.split(' ')
      textList.pop()
      textList.push(input)
      self._view.input.innerText = textList
      self._view.input.focus()
      self.putCursor2End(self._view.input)
    })
    self._commands = {}
    self.commands = {}
    self._JOURNAL = []
    self._jobs = []
    self._activeWorkspace = TERMINAL_GLOBAL_WORKSPACE
    self._workspaceSyncTimers = []
    self._workspaceSyncGeneration = 0
    self._onWorkspaceChanged = (workspace) => {
      if (self._isResolvedWorkspace(workspace)) {
        self._stopWorkspaceSync()
        self._setWorkspaceScope(workspace)
      } else {
        // The React workspace view can briefly emit its sentinel while it
        // restores the persisted selection. Re-query for a bounded period so
        // Terminal cannot remain permanently labelled "loading…" when that
        // early event was the only one observed.
        self._startWorkspaceSync()
      }
    }
    self._pendingTxCountInterval = null
    self._INDEX = {}
    self._INDEX.all = []
    self._INDEX.allMain = []
    self._INDEX.commands = {}
    self._INDEX.commandsMain = {}
    self.registerCommand('html', self._blocksRenderer('html'), { activate: true })
    self.registerCommand('log', self._blocksRenderer('log'), { activate: true })
    self.registerCommand('info', self._blocksRenderer('info'), { activate: true })
    self.registerCommand('warn', self._blocksRenderer('warn'), { activate: true })
    self.registerCommand('error', self._blocksRenderer('error'), { activate: true })
    self.registerCommand('script', function execute (args, scopedCommands, append, workspace) {
      var script = String(args[0])
      self._shell(script, scopedCommands, function (error, output) {
        if (error) scopedCommands.error(error)
        else if (output) scopedCommands.log(output)
      }, workspace)
    }, { activate: true })
    // `value` is the logged args array; match `query` as a substring against any
    // element. (Array.indexOf only matches a whole element exactly, so substring
    // search of console output silently found nothing.)
    function basicFilter (value, query) {
      try {
        if (Array.isArray(value)) return value.some((v) => String(v).indexOf(query) !== -1)
        return String(value).indexOf(query) !== -1
      } catch (e) { return false }
    }

    self.registerFilter('log', basicFilter)
    self.registerFilter('info', basicFilter)
    self.registerFilter('warn', basicFilter)
    self.registerFilter('error', basicFilter)
    self.registerFilter('script', basicFilter)
    self.registerFilter('html', (args, query) => args.some(node => matchesSearch([
      node && node.textContent,
      node && node.getAttribute && node.getAttribute('data-transaction-search')
    ], query)))

    if (opts.shell) self._shell = opts.shell // ???
    register(self)
  }

  onActivation () {
    this.startPendingTxCountPolling()
    this.on('filePanel', 'setWorkspace', this._onWorkspaceChanged)
    this.on('filePanel', 'renameWorkspace', workspace => this._renameWorkspaceOutput(workspace))
    this._startWorkspaceSync()
    this.on('scriptRunner', 'log', (msg) => {
      this._scriptRunnerMessage('log', msg)
    })
    this.on('scriptRunner', 'info', (msg) => {
      this._scriptRunnerMessage('info', msg)
    })
    this.on('scriptRunner', 'warn', (msg) => {
      this._scriptRunnerMessage('warn', msg)
    })
    this.on('scriptRunner', 'error', (msg) => {
      this._scriptRunnerMessage('error', msg)
    })
  }

  _scriptRunnerMessage (level, msg) {
    const command = this.commands[level]
    const workspace = resolveWorkspaceOutput(msg.workspace)
    if (typeof workspace === 'string') command.forWorkspace(workspace, ...msg.data)
    else command(...msg.data)
  }

  onDeactivation () {
    this.stopPendingTxCountPolling()
    this._stopWorkspaceSync()
    this.off('scriptRunner', 'log')
    this.off('scriptRunner', 'info')
    this.off('scriptRunner', 'warn')
    this.off('scriptRunner', 'error')
    this.off('filePanel', 'setWorkspace')
    this.off('filePanel', 'renameWorkspace')
  }

  _renameWorkspaceOutput ({ previousName, name } = {}) {
    if (!previousName || !name || previousName === name) return
    renameWorkspaceOutputScope(previousName, name)
    this._JOURNAL.forEach(item => {
      if (item?.workspace === previousName) item.workspace = name
      if (item?.root?.workspace === previousName) item.root.workspace = name
    })
    this._renderActiveWorkspaceJournal()
  }

  _workspaceName (workspace) {
    if (workspace && typeof workspace === 'object') return String(workspace.name || '').trim()
    return String(workspace || '').trim()
  }

  _isResolvedWorkspace (workspace) {
    const name = this._workspaceName(workspace)
    return Boolean(name && name !== NO_WORKSPACE && name !== TERMINAL_GLOBAL_WORKSPACE)
  }

  _stopWorkspaceSync () {
    this._workspaceSyncGeneration++
    this._workspaceSyncTimers.forEach((timer) => clearTimeout(timer))
    this._workspaceSyncTimers = []
  }

  _startWorkspaceSync () {
    this._stopWorkspaceSync()
    const generation = this._workspaceSyncGeneration
    this._workspaceSyncTimers = WORKSPACE_SYNC_DELAYS_MS.map((delay) => setTimeout(async () => {
      if (generation !== this._workspaceSyncGeneration) return
      try {
        const workspace = await this.call('filePanel', 'getCurrentWorkspace')
        if (generation !== this._workspaceSyncGeneration || !this._isResolvedWorkspace(workspace)) return
        this._setWorkspaceScope(workspace)
        this._stopWorkspaceSync()
      } catch (error) {
        // A later bounded attempt can still succeed while File Panel mounts.
      }
    }, delay))
  }

  _setWorkspaceScope (workspace) {
    const name = this._workspaceName(workspace)
    if (!this._isResolvedWorkspace(name) || name === this._activeWorkspace) return
    this._resetUnread?.()
    this._activeWorkspace = name
    if (this._view.workspaceScope) {
      this._view.workspaceScope.replaceChildren(i18nText('Workspace: {name}', { name }))
      this._view.workspaceScope.removeAttribute('data-i18n-title')
      bindAttribute(this._view.workspaceScope, 'title', uiMessage('Terminal output for {name}. Output from other workspaces is hidden.', { name }))
    }
    this._renderActiveWorkspaceJournal()
  }

  _itemInActiveWorkspace (item) {
    return !!item && (item.workspace === TERMINAL_GLOBAL_WORKSPACE || item.workspace === this._activeWorkspace)
  }

  _renderActiveWorkspaceJournal () {
    if (!this._view.journal) return
    const fragment = document.createDocumentFragment()
    this._JOURNAL.forEach((item) => {
      if (item && item.el && !item.hide && !item.cleared && this._itemInActiveWorkspace(item)) fragment.appendChild(item.el)
    })
    this._view.journal.innerHTML = ''
    this._view.journal.appendChild(fragment)
    this.scroll2bottom()
  }

  startPendingTxCountPolling () {
    if (this._pendingTxCountInterval || !this._view.pendingTxCount) return
    this._pendingTxCountInterval = setInterval(async () => {
      try {
        this._view.pendingTxCount.textContent = String(this.blockchain.pendingTransactionsCount())
      } catch (err) {
        console.error('Failed to fetch pending tx count:', err)
      }
    }, 1000)
  }

  stopPendingTxCountPolling () {
    if (!this._pendingTxCountInterval) return
    clearInterval(this._pendingTxCountInterval)
    this._pendingTxCountInterval = null
  }

  log (message) {
    // `script` is a real terminal command which delegates to scriptRunner and
    // executes code. Engine-dispatched log calls must never reach command-like
    // handlers: otherwise Terminal becomes a trusted hop around scriptRunner's
    // own external-call permission gate. Direct host UI use has no
    // currentRequest and retains the complete command set.
    if (this.currentRequest) assertSafePluginTerminalMessage(message)
    var command = this.commands[message.type]
    if (typeof command === 'function') {
      if (typeof message.value === 'string' && message.type === 'html') {
        var el = document.createElement('div')
        el.innerHTML = DOMPurify.sanitize(message.value, {
          ALLOWED_TAGS: ['a', 'b', 'p', 'em', 'strong', 'div', 'span', 'ul', 'li', 'ol', 'hr'],
          ALLOWED_ATTR: ['href', 'rel']
        })
        sanitizeTerminalLinks(el)
        el.querySelectorAll('a[href]').forEach((anchor) => {
          anchor.setAttribute('rel', 'noopener noreferrer nofollow')
          anchor.setAttribute('target', '_blank')
        })
        message.value = el
      }
      command(message.value)
    };
  }

  logHtml (html) {
    var command = this.commands.html
    if (typeof command === 'function') command(html)
  }

  async debugTransaction (hash) {
    try {
      if (!await this._opts.appManager.isActive('debugger')) await this._opts.appManager.activatePlugin('debugger')
      await this.call('menuicons', 'select', 'debugger')
      return await this.call('debugger', 'debug', hash)
    } catch (error) {
      const message = t('Could not open the debugger. Check the connection and click Debug again. Details: {reason}', { reason: error.message || String(error) })
      this.log({ type: 'error', value: message })
      return { ok: false, message }
    }
  }

  setExpanded (expanded) {
    const button = this._view.icon
    if (!button) return
    button.classList.toggle('fa-angle-double-down', expanded)
    button.classList.toggle('fa-angle-double-up', !expanded)
    button.setAttribute('aria-expanded', String(expanded))
    // The toolbar remains visible when collapsed. Hide its log/input rather
    // than leaving an overflowing focus target that can scroll editor tabs
    // behind the application header.
    if (this._view.term) this._view.term.style.display = expanded ? '' : 'none'
  }

  focus () {
    if (this._view.input) this._view.input.focus()
  }

  render () {
    var self = this
    if (self._view.el) return self._view.el
    self._view.journal = yo`<div id="journal" class=${css.journal} data-id="terminalJournal"></div>`
    self._view.input = yo`
      <span class=${css.input} role="textbox" aria-multiline="true" data-i18n-aria-label="JavaScript console" aria-label="JavaScript console" data-i18n-title="Enter to run; Ctrl+Enter for a new line" title="Enter to run; Ctrl+Enter for a new line" onload=${() => { this.focus() }} onpaste=${paste} onkeydown=${change}></span>
    `
    self._view.input.setAttribute('spellcheck', 'false')
    self._view.input.setAttribute('contenteditable', 'true')
    self._view.input.setAttribute('id', 'terminalCliInput')
    self._view.input.setAttribute('data-id', 'terminalCliInput')

    self._view.input.innerText = '\n'
    self._view.cli = yo`
      <div id="terminalCli" data-id="terminalCli" class="${css.cli}" onclick=${focusinput}>
        <span class=${css.prompt}>${'>'}</span>
        ${self._view.input}
      </div>
    `

    self._view.icon = yo`
      <button type="button" onmouseenter=${hover} onmouseleave=${hover} onclick=${minimize}
      data-i18n-aria-label="Toggle terminal" aria-label="Toggle terminal" aria-expanded="true"
      class="mx-2 ${css.toggleTerminal} fas fa-angle-double-down" data-id="terminalToggleIcon"></button>`
    self._view.dragbar = yo`
      <div onmousedown=${mousedown} class=${css.dragbarHorizontal}></div>`

    self._view.pendingTxCount = yo`<div class="mx-2" data-i18n-title='Pending Transactions' title='Pending Transactions'>0</div>`
    self._view.workspaceScope = yo`<div class="mx-2 ${css.workspaceScope}" data-id="terminalWorkspaceScope" data-i18n-title="Terminal output is scoped to the active workspace" title="Terminal output is scoped to the active workspace">${i18nText('Workspace: {name}', { name: self._activeWorkspace === TERMINAL_GLOBAL_WORKSPACE ? uiMessage('loading…') : self._activeWorkspace })}</div>`
    self._view.inputSearch = yo`<input
      spellcheck="false"
      type="text"
      class="border ${css.filter} form-control"
      id="searchInput"
      oninput=${filter}
      data-i18n-placeholder="Search with transaction hash or address" placeholder="Search with transaction hash or address"
      data-i18n-aria-label="Search with transaction hash or address" aria-label="Search with transaction hash or address"
      data-id="terminalInputSearch">
    </input>`
    self._view.bar = yo`
      <div class="${css.bar}">
        ${self._view.dragbar}
        <div class="${css.menu} border-top border-dark bg-light" data-id="terminalToggleMenu">
          ${self._view.icon}
          <button type="button" class="mx-2 btn btn-link p-0" id="clearConsole" data-id="terminalClearConsole" data-i18n-aria-label="Clear console" aria-label="Clear console" onclick=${clear}>
            <i class="fas fa-ban" aria-hidden="true" data-i18n-title="Clear console" title="Clear console"
            onmouseenter=${hover} onmouseleave=${hover}></i>
          </button>
          ${self._view.workspaceScope}
          ${self._view.pendingTxCount}
          <div class=${css.verticalLine}></div>
          <!---
          <div class="pt-1 h-80 mx-3 align-items-center ${css.listenOnNetwork} custom-control custom-checkbox">
            <input
              class="custom-control-input"
              id="listenNetworkCheck"
              onchange=${listenOnNetwork}
              type="checkbox"
              data-i18n-title="If checked Remix will listen on all transactions mined in the current environment and not only transactions created by you" title="If checked Remix will listen on all transactions mined in the current environment and not only transactions created by you"
            >
            <label
              class="pt-1 form-check-label custom-control-label text-nowrap""
              title="If checked Remix will listen on all transactions mined in the current environment and not only transactions created by you"
              for="listenNetworkCheck"
            >
              listen on network
            </label>
          </div>
          --->
          <div class=${css.search}>
            <i class="fas fa-search ${css.searchIcon} bg-light" aria-hidden="true"></i>
            ${self._view.inputSearch}
          </div>
        </div>
      </div>
    `
    self._view.term = yo`
      <div class="${css.terminal_container}" tabindex="0" role="log" aria-label="Terminal output" data-id="terminalContainer" data-i18n-aria-label="Terminal output" onscroll=${throttle(reattach, 10)} onkeydown=${focusinput}>
        ${self._components.autoCompletePopup.render()}
        <div data-id="terminalContainerDisplay" style="
          position: absolute;
          height: 100%;
          width: 100%;
          opacity: 0.1;
          z-index: -1;
        "></div>
        <div class=${css.terminal}>
            ${self._view.journal}
            ${self._view.cli}
        </div>
      </div>
    `
    self._view.el = yo`
      <div class="${css.panel}" style="height: 250px;">
        ${self._view.bar}
        ${self._view.term}
      </div>
    `
    self.startPendingTxCountPolling()

    function listenOnNetwork (ev) {
      self.event.trigger('listenOnNetWork', [ev.currentTarget.checked])
    }
    function paste (event) {
      const selection = window.getSelection()
      if (!selection.rangeCount) return false
      event.preventDefault()
      event.stopPropagation()
      var clipboard = (event.clipboardData || window.clipboardData)
      var text = clipboard.getData('text/plain')
      // Preserve Unicode and newlines, but insert only a text node. Going
      // through `div.innerHTML = text` first would parse the string as HTML —
      // e.g. an `<img src=x onerror=...>` fires its handler even on a detached
      // node — so build the text node directly instead.
      var textnode = document.createTextNode(text)
      const range = selection.getRangeAt(0)
      range.deleteContents()
      range.insertNode(textnode)
      range.setStartAfter(textnode)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
      self.scroll2bottom()
    }
    function throttle (fn, wait) {
      var time = Date.now()
      return function debounce () {
        if ((time + wait - Date.now()) < 0) {
          fn.apply(this, arguments)
          time = Date.now()
        }
      }
    }
    var css2 = csjs`
      .anchor            {
        position         : static;
        border-top       : 2px dotted blue;
        height           : 10px;
      }
      .overlay           {
        position         : absolute;
        width            : 100%;
        display          : flex;
        align-items      : center;
        justify-content  : center;
        bottom           : 0;
        right            : 15px;
        min-height       : 20px;
      }
      .text              {
        z-index          : 2;
        color            : black;
        font-weight      : bold;
        pointer-events   : none;
      }
      .background        {
        z-index          : 1;
        opacity          : 0.8;
        background-color : #a6aeba;
        cursor           : pointer;
      }
      .ul                 {
        padding-left     : 20px;
        padding-bottom   : 5px;
      }
    `
    var text = yo`<div class="${css2.overlay} ${css2.text}"></div>`
    var background = yo`<div class="${css2.overlay} ${css2.background}"></div>`
    var placeholder = yo`<div class=${css2.anchor}>${background}${text}</div>`
    var inserted = false
    self._unreadPlaceholder = placeholder
    self._resetUnread = () => {
      placeholder.remove()
      inserted = false
      self._unreadStartIndex = undefined
      delete self.scroll2bottom
    }

    window.addEventListener('resize', function (event) {
      self.event.trigger('resize', [])
    })

    function focusinput (event) {
      if (
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.key === 'Down' ||
        event.key === 'ArrowDown' ||
        event.key === 'Up' ||
        event.key === 'ArrowUp' ||
        event.key === 'Left' ||
        event.key === 'ArrowLeft' ||
        event.key === 'Right' ||
        event.key === 'ArrowRight' ||
        event.key === 'Esc' ||
        event.key === 'Escape'
      ) return

      refocus()
    }

    function refocus () {
      self._view.input.focus()
      reattach({ currentTarget: self._view.term })
      delete self.scroll2bottom
      self.scroll2bottom()
    }
    function reattach (event) {
      var el = event.currentTarget
      var isBottomed = el.scrollHeight - el.scrollTop - el.clientHeight < 30
      if (isBottomed) {
        if (inserted) {
          text.innerText = ''
          background.onclick = undefined
          if (placeholder.parentElement) self._view.journal.removeChild(placeholder)
        }
        inserted = false
        self._unreadStartIndex = undefined
        delete self.scroll2bottom
      } else {
        if (!inserted) {
          self._view.journal.appendChild(placeholder)
          self._unreadStartIndex = self._INDEX.all.length
        }
        inserted = true
        check()
        if (!placeholder.nextElementSibling) {
          placeholder.style.display = 'none'
        } else {
          placeholder.style = ''
        }
        self.scroll2bottom = function () {
          var next = placeholder.nextElementSibling
          if (next) {
            placeholder.style = ''
            check()
            var messages = 1
            while ((next = next.nextElementSibling)) messages += 1
            text.replaceChildren(i18nText('{count} new unread log entries', { count: messages }))
          } else {
            placeholder.style.display = 'none'
          }
        }
      }
    }
    function check () {
      var pos1 = self._view.term.offsetHeight + self._view.term.scrollTop - (self._view.el.offsetHeight * 0.15)
      var pos2 = placeholder.offsetTop
      if ((pos1 - pos2) > 0) {
        text.style.display = 'none'
        background.style.position = 'relative'
        background.style.opacity = 0.3
        background.style.right = 0
        background.style.borderBox = 'content-box'
        background.style.padding = '2px'
        background.style.height = (self._view.journal.offsetHeight - (placeholder.offsetTop + placeholder.offsetHeight)) + 'px'
        background.onclick = undefined
        background.style.cursor = 'default'
        background.style.pointerEvents = 'none'
      } else {
        background.style = ''
        text.style = ''
        background.onclick = function (event) {
          placeholder.scrollIntoView()
          check()
        }
      }
    }
    function hover (event) { event.currentTarget.classList.toggle(css.hover) }
    function minimize (event) {
      event.preventDefault()
      event.stopPropagation()
      if (event.button === 0) {
        self.event.trigger('resize', [])
      }
    }
    var filtertimeout = null
    function filter (event) {
      if (filtertimeout) {
        clearTimeout(filtertimeout)
      }
      filtertimeout = setTimeout(() => {
        self.updateJournal({ type: 'search', value: self._view.inputSearch.value })
        self.scroll2bottom()
      }, 500)
    }
    function clear (event) {
      refocus()
      self._JOURNAL.forEach((item) => {
        if (self._itemInActiveWorkspace(item)) item.cleared = true
      })
      self._jobs = self._jobs.filter((item) => !self._itemInActiveWorkspace(item))
      self._view.journal.innerHTML = ''
    }
    // ----------------- resizeable ui ---------------
    function mousedown (event) {
      event.preventDefault()
      if (event.which === 1) {
        moveGhostbar(event)
        document.body.appendChild(ghostbar)
        document.addEventListener('mousemove', moveGhostbar)
        document.addEventListener('mouseup', removeGhostbar)
        document.addEventListener('keydown', cancelGhostbar)
      }
    }
    function cancelGhostbar (event) {
      if (event.keyCode === 27) {
        document.body.removeChild(ghostbar)
        document.removeEventListener('mousemove', moveGhostbar)
        document.removeEventListener('mouseup', removeGhostbar)
        document.removeEventListener('keydown', cancelGhostbar)
      }
    }
    function moveGhostbar (event) { // @NOTE HORIZONTAL ghostbar
      ghostbar.style.top = self._api.getPosition(event) + 'px'
    }
    function removeGhostbar (event) {
      document.body.removeChild(ghostbar)
      document.removeEventListener('mousemove', moveGhostbar)
      document.removeEventListener('mouseup', removeGhostbar)
      document.removeEventListener('keydown', cancelGhostbar)
      self.event.trigger('resize', [self._api.getPosition(event)])
    }

    self._cmdHistory = []
    self._cmdIndex = -1
    self._cmdTemp = ''

    var intro = yo`
      <div><div> - ${i18nText('Welcome to Tron IDE {version}', { version: packageJson.version })} - </div><br>
      <!--
      <div>You can use this terminal to: </div>
      <ul class=${css2.ul}>
        <li>Check transactions details and start debugging.</li>
        <li>Execute JavaScript scripts:
          <br />
          <i> - Input a script directly in the command line interface </i>
          <br />
          <i> - Select a Javascript file in the file explorer and then run \`remix.execute()\` or \`remix.exeCurrent()\`  in the command line interface  </i>
          <br />
          <i> - Right click on a JavaScript file in the file explorer and then click \`Run\` </i>
        </li>
      </ul>
      <div>The following libraries are accessible:</div>
      <ul class=${css2.ul}>
        <li><a target="_blank" href="https://github.com/tronprotocol/tronweb">TronWeb 4.0.0</a></li>
        <li>remix (run remix.help() for more info)</li>
      </ul>
      -->
      </div>
    `

    self._shell('remix.help()', self.commands, () => {})
    self.commands.html(intro)

    self._components.txLogger = new TxLogger(this, self.blockchain)
    self._components.txLogger.event.register('debuggingRequested', async (hash) => {
      await this.debugTransaction(hash)
    })

    return self._view.el

    function wrapScript (script) {
      return prepareTerminalScript(script)
    }
    function change (event) {
      if (self._components.autoCompletePopup.handleAutoComplete(
        event,
        self._view.input.innerText)) return
      if (self._view.input.innerText.length === 0) self._view.input.innerText += '\n'
      if (event.which === 13) {
        if (event.ctrlKey) { // <ctrl+enter>
          self._view.input.innerText += '\n'
          self.putCursor2End(self._view.input)
          self.scroll2bottom()
          self._components.autoCompletePopup.removeAutoComplete()
        } else { // <enter>
          self._cmdIndex = -1
          self._cmdTemp = ''
          event.preventDefault()
          // A command can synchronously open a modal (for example
          // remix.loadgist('')). Do not let the same Enter continue bubbling
          // to the modal's document-level key handler and immediately accept
          // and close a prompt the user has not seen yet.
          event.stopPropagation()
          var script = self._view.input.innerText.trim()
          self._view.input.innerText = '\n'
          if (script.length) {
            self._cmdHistory.unshift(script)
            self.commands.script(wrapScript(script))
          }
          self._components.autoCompletePopup.removeAutoComplete()
        }
      } else if (event.which === 38) { // <arrowUp>
        event.preventDefault()
        var len = self._cmdHistory.length
        if (len === 0) return
        // Capture the complete draft on navigation, not before each character
        // has been inserted by the contenteditable keydown default action.
        if (self._cmdIndex === -1) self._cmdTemp = self._view.input.innerText === '\n' ? '' : self._view.input.innerText
        if (self._cmdHistory.length - 1 > self._cmdIndex) {
          self._cmdIndex++
        }
        self._view.input.innerText = self._cmdHistory[self._cmdIndex]
        self.putCursor2End(self._view.input)
        self.scroll2bottom()
      } else if (event.which === 40) { // <arrowDown>
        event.preventDefault()
        if (self._cmdIndex < 0) return
        self._cmdIndex--
        self._view.input.innerText = self._cmdIndex >= 0 ? self._cmdHistory[self._cmdIndex] : self._cmdTemp
        self.putCursor2End(self._view.input)
        self.scroll2bottom()
      }
    }
  }

  putCursor2End (editable) {
    var range = document.createRange()
    range.selectNode(editable)
    var child = editable
    var chars

    while (child) {
      if (child.lastChild) child = child.lastChild
      else break
      if (child.nodeType === Node.TEXT_NODE) {
        chars = child.textContent.length
      } else {
        chars = child.innerHTML.length
      }
    }

    range.setEnd(child, chars)
    var toStart = true
    var toEnd = !toStart
    range.collapse(toEnd)

    var sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)

    editable.focus()
  }

  updateJournal (filterEvent) {
    var self = this
    var commands = self.data.activeFilters.commands
    var value = filterEvent.value
    if (filterEvent.type === 'select') {
      commands[value] = true
      if (!self._INDEX.commandsMain[value]) return
      self._INDEX.commandsMain[value].forEach(item => {
        item.root.steps.forEach(item => { self._JOURNAL[item.gidx] = item })
        self._JOURNAL[item.gidx] = item
      })
    } else if (filterEvent.type === 'deselect') {
      commands[value] = false
      if (!self._INDEX.commandsMain[value]) return
      self._INDEX.commandsMain[value].forEach(item => {
        item.root.steps.forEach(item => { self._JOURNAL[item.gidx].hide = true })
        self._JOURNAL[item.gidx].hide = true
      })
    } else if (filterEvent.type === 'search') self.data.activeFilters.input = String(value || '').trim()
    // Re-evaluate on new logs and attempt updates as well as query changes.
    // Otherwise a late receipt or a pending -> failed card bypasses the filter.
    const query = self.data.activeFilters.input || ''
    var df = document.createDocumentFragment()
    const paused = self._unreadStartIndex !== undefined && self._unreadPlaceholder
    const scrollTop = self._view.term?.scrollTop
    let unreadInserted = false
    self._JOURNAL.forEach(item => {
      if (!item) return
      const filter = self.data.filterFns[item.cmd]
      item.hide = !commands[item.cmd] || (item.root?.cmd && !commands[item.root.cmd]) || !!(query && !((filter && filter(item.args, query)) || matchesSearch([item.el?.textContent], query)))
      if (item && item.el && !item.hide && !item.cleared && self._itemInActiveWorkspace(item)) {
        if (paused && !unreadInserted && item.gidx >= self._unreadStartIndex) {
          df.appendChild(self._unreadPlaceholder)
          unreadInserted = true
        }
        df.appendChild(item.el)
      }
    })
    if (query && !df.childNodes.length) df.appendChild(yo`<div role="status" class="p-2 text-muted" data-id="terminalNoMatches">${i18nText('No matching transactions or logs.')}</div>`)
    if (paused && !unreadInserted) df.appendChild(self._unreadPlaceholder)
    self._view.journal.innerHTML = ''
    self._view.journal.appendChild(df)
    if (paused && self._view.term) self._view.term.scrollTop = scrollTop
  }

  _appendItem (item) {
    var self = this
    var { gidx } = item
    self._JOURNAL[gidx] = item
    if (!self._jobs.length) {
      requestAnimationFrame(function updateTerminal () {
        self._jobs = []
        self.updateJournal({ type: 'refresh' })
        self.scroll2bottom()
      })
    }
    if (self.data.activeFilters.commands[item.cmd]) self._jobs.push(item)
  }

  scroll2bottom () {
    var self = this
    setTimeout(function () {
      self._view.term.scrollTop = self._view.term.scrollHeight
    }, 0)
  }

  _blocksRenderer (mode) {
    if (mode === 'html') {
      return function logger (args, scopedCommands, append) {
        if (args.length) append(args[0])
      }
    }
    mode = {
      log: 'text-body',
      info: 'text-body',
      warn: 'text-warning',
      error: 'text-danger'
    }[mode] // defaults

    if (mode) {
      const filterUndefined = (el) => el !== undefined
      return function logger (args, scopedCommands, append) {
        const visibleArgs = args.filter(filterUndefined)
        var types = visibleArgs.map(type)
        var values = javascriptserialize.apply(null, visibleArgs).map(function (val, idx) {
          if (typeof visibleArgs[idx] === 'string') {
            val = createPreWrappedTextNode(visibleArgs[idx])
          }
          if (types[idx] === 'element') val = jsbeautify.html(val)
          return val
        })
        if (values.length) {
          append(yo`<span class="${mode}" >${values}</span>`)
        }
      }
    } else {
      throw new Error('mode is not supported')
    }
  }

  _scopeCommands (append, workspace = this._activeWorkspace) {
    var self = this
    var scopedCommands = {}
    Object.keys(self.commands).forEach(function makeScopedCommand (cmd) {
      var command = self._commands[cmd]
      scopedCommands[cmd] = function _command () {
        var args = [...arguments]
        command(args, scopedCommands, el => append(cmd, args, blockify(el)), workspace)
      }
    })
    return scopedCommands
  }

  registerFilter (commandName, filterFn) {
    this.data.filterFns[commandName] = filterFn
  }

  registerCommand (name, command, opts) {
    var self = this
    name = String(name)
    if (self._commands[name]) throw new Error(`command "${name}" exists already`)
    if (typeof command !== 'function') throw new Error(`invalid command: ${command}`)
    self._commands[name] = command
    self._INDEX.commands[name] = []
    self._INDEX.commandsMain[name] = []
    const invoke = function (workspace, args) {
      var steps = []
      var root = { steps, cmd: name, workspace }
      var ITEM = { root, cmd: name, workspace: root.workspace }
      root.gidx = self._INDEX.allMain.push(ITEM) - 1
      root.idx = self._INDEX.commandsMain[name].push(ITEM) - 1
      function append (cmd, params, el) {
        var item
        if (cmd) { // subcommand
          item = { el, cmd, root }
        } else { // command
          item = ITEM
          item.el = el
          cmd = name
        }
        item.gidx = self._INDEX.all.push(item) - 1
        item.idx = self._INDEX.commands[cmd].push(item) - 1
        item.step = steps.push(item) - 1
        item.args = params
        item.workspace = root.workspace
        self._appendItem(item)
      }
      var scopedCommands = self._scopeCommands(append, workspace)
      command(args, scopedCommands, el => append(null, args, blockify(el)), workspace)
    }
    self.commands[name] = (...args) => invoke(self._activeWorkspace, args)
    self.commands[name].forWorkspace = (workspace, ...args) => invoke(workspace, args)
    var help = typeof command.help === 'string' ? command.help : [
      '// no help available for:',
      `terminal.commands.${name}(...)`
    ].join('\n')
    self.commands[name].toString = _ => { return help }
    self.commands[name].help = help
    self.data.activeFilters.commands[name] = opts && opts.activate
    if (opts.filterFn) {
      self.registerFilter(name, opts.filterFn)
    }
    return self.commands[name]
  }

  async _shell (script, scopedCommands, done, workspace = this._activeWorkspace) { // default shell
    // Capture before cold activation can yield to a rename. The serialized
    // identity remains stable across the ScriptRunner iframe boundary.
    const outputScope = { name: workspace, outputId: captureWorkspaceOutputId(workspace) }
    if (script.indexOf('remix:') === 0) {
      return done(null, 'This type of command has been deprecated and is not functionning anymore. Please run remix.help() to list available commands.')
    }
    var self = this
    if (script.indexOf('remix.') === 0) {
      // we keep the old feature. This will basically only be called when the command is querying the "remix" object.
      // for all the other case, we use the Code Executor plugin
      var context = domTerminalFeatures(self, scopedCommands, self.blockchain)
      try {
        var cmds = vm.createContext(context)
        var result = vm.runInContext(script, cmds)
        return done(null, result)
      } catch (error) {
        return done(error.message)
      }
    }
    try {
      if (isTerminalGitCommand(script)) {
        throw new Error('Terminal Git commands are unavailable. Use the Git panel for workspace version control.')
      }
      // Concurrent cold commands must share activation, not the executions:
      // each script still keeps its own result, permission check and workspace.
      // Like debugTransaction, await the host lifecycle rather than the shorter
      // RPC queue timeout, which can finish before iframe cleanup is complete.
      if (!this._scriptRunnerActivation) {
        this._scriptRunnerActivation = this._opts.appManager.activatePlugin('scriptRunner')
          .finally(() => { this._scriptRunnerActivation = null })
      }
      await this._scriptRunnerActivation
      const result = await this.call('scriptRunner', 'execute', script, undefined, outputScope)
      if (result) scopedCommands.html(yo`<pre>${result}</pre>`)
      done()
    } catch (error) {
      done(error.message || error)
    }
  }
}

function isTerminalGitCommand (script) {
  return /^git(?:\s|$)/.test(String(script).trim())
}

function domTerminalFeatures (self, scopedCommands, blockchain) {
  return {
    remix: self._components.cmdInterpreter
  }
}

function blockify (el) { return yo`<div class="px-4 ${css.block}" data-id="block_${el.getAttribute ? el.getAttribute('id') : ''}">${el}</div>` }

module.exports = Terminal
module.exports.assertSafePluginTerminalMessage = assertSafePluginTerminalMessage
module.exports.isTerminalGitCommand = isTerminalGitCommand
