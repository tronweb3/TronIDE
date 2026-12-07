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

import { AbstractPanel } from './panel'
import * as packageJson from '../../../../../package.json'
import React from 'react'  // eslint-disable-line
import ReactDOM from 'react-dom'

const EventEmitter = require('events')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { joinUiMessages } = require('../../../../../libs/remix-ui/i18n/messages')
const csjs = require('csjs-inject')
const NARROW_PANEL_QUERY = '(max-width: 1023px)'
const CODE_READER_READY_TIMEOUT_MS = 5000
const CODE_READER_READY_POLL_MS = 25

let codeReaderModulePromise

function loadCodeReaderModule () {
  if (!codeReaderModulePromise) {
    codeReaderModulePromise = import(
      /* webpackChunkName: "ai-panel" */
      '@remix-code-reader'
    ).catch((error) => {
      // Webpack permits a failed chunk request to be retried. Mirror that here
      // instead of pinning one transient network error for the whole session.
      codeReaderModulePromise = null
      throw error
    })
  }
  return codeReaderModulePromise
}

const css = csjs`
  .pluginsContainer {
    width: 100%;
    height: 100%;
    display: flex;
    overflow-y: hidden;
  }
  .loading {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: var(--text, #a2a3bd);
    font-size: 13px;
  }
  .retry {
    border: 1px solid var(--border-color, #5b5c78);
    border-radius: 4px;
    padding: 6px 12px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
`

const profile = {
  name: 'aiPanel',
  displayName: 'Ai Panel',
  description: '',
  version: packageJson.version,
  methods: ['addView', 'removeView', 'hide', 'conceal', 'ask', 'startTask', 'getTaskReadiness', 'explainError', 'explainContract', 'aiComplete', 'hasAiKey'],
  events: ['aiPluginClosed', 'focusChanged']
}

export class AiPanel extends AbstractPanel {
  constructor (appManager, config) {
    super(profile)
    this.appManager = appManager
    this.config = config
    this.init()
    this.events = new EventEmitter()
    this._codeReaderModule = null
    this._codeReaderLoadPromise = null
    this._codeReaderLoadScheduled = false
    this.reconcileNarrowLayout = this.reconcileNarrowLayout.bind(this)
    window.addEventListener('resize', this.reconcileNarrowLayout)
  }

  focus (name) {
    this.emit('focusChanged', name)
    super.focus(name)
  }

  async showContent (name) {
    super.showContent(name)
  }

  init () {
    this.appManager.event.on('activate', ({ name, location, displayName, icon }) => {
      if (location === 'aiPanel') {
        this.showContent(name)
      }
    })
  }

  // Ensure the AI panel is visible (mirrors the "show" half of hide()'s toggle)
  // without flipping it closed when it is already open. Re-renders CodeReader so
  // the Chat component is mounted before we inject a prompt.
  async reveal () {
    const el = document.getElementById('ai-panel')
    if (!el) return
    const isHidden = el.style.display === 'none' || el.style.width === '0px'
    if (isHidden) this.setPanelVisibility(true)
    else this.focusAiPanelOnNarrowLayout()
    await this.ensureCodeReader()
  }

  renderCodeReader () {
    if (!this.aiPanelEl || !this._codeReaderModule) return
    const CodeReader = this._codeReaderModule.default
    ReactDOM.render(
      React.createElement(CodeReader, {
        plugin: this,
        aiPanelvisible: this.aiPanelvisible
      }),
      this.aiPanelEl
    )
  }

  renderCodeReaderStatus (error) {
    if (!this.aiPanelEl || this._codeReaderModule) return
    const message = error ? 'AI Assistant could not load.' : 'Loading AI Assistant…'
    const status = yo`<div class=${css.loading} data-id="aiPanelLoading" role="status" aria-live="polite">${i18nText(message)}</div>`
    if (error) {
      const retry = yo`<button type="button" class=${css.retry} data-id="aiPanelRetry">${i18nText('Retry')}</button>`
      retry.addEventListener('click', () => { this.ensureCodeReader().catch(() => {}) })
      status.appendChild(retry)
    }
    this.aiPanelEl.replaceChildren(status)
  }

  async ensureCodeReader () {
    if (this._codeReaderModule) {
      this.renderCodeReader()
      return this._codeReaderModule
    }
    if (this._codeReaderLoadPromise) return this._codeReaderLoadPromise
    this.renderCodeReaderStatus()
    this._codeReaderLoadPromise = loadCodeReaderModule()
      .then((module) => {
        this._codeReaderModule = module
        this.renderCodeReader()
        return module
      })
      .catch((error) => {
        this._codeReaderModule = null
        this._codeReaderLoadPromise = null
        this.renderCodeReaderStatus(error)
        console.error('AI Assistant chunk failed to load:', error)
        throw error
      })
    return this._codeReaderLoadPromise
  }

  async waitForCodeReaderReady () {
    const deadline = Date.now() + CODE_READER_READY_TIMEOUT_MS
    while (typeof this._getAITaskReadinessFn !== 'function' && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, CODE_READER_READY_POLL_MS))
    }
    return typeof this._getAITaskReadinessFn === 'function'
  }

  scheduleCodeReaderLoad () {
    if (this._codeReaderLoadScheduled || this._codeReaderModule || this._codeReaderLoadPromise) return
    this._codeReaderLoadScheduled = true
    const load = () => {
      this._codeReaderLoadScheduled = false
      if (this.isPanelVisible()) this.ensureCodeReader().catch(() => {})
    }
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(load, { timeout: 500 })
    } else {
      window.requestAnimationFrame(() => window.setTimeout(load, 0))
    }
  }

  isNarrowLayout () {
    return typeof window.matchMedia === 'function' && window.matchMedia(NARROW_PANEL_QUERY).matches
  }

  isPanelVisible () {
    const el = document.getElementById('ai-panel')
    return Boolean(el && el.style.display !== 'none' && el.style.width !== '0px')
  }

  focusAiPanelOnNarrowLayout () {
    if (!this.isNarrowLayout()) return
    const sidePanel = document.getElementById('side-panel')
    if (!sidePanel || sidePanel.style.display === 'none') return
    sidePanel.style.display = 'none'
    const resizeHandle = sidePanel.nextElementSibling
    if (resizeHandle) resizeHandle.style.display = 'none'
  }

  reconcileNarrowLayout () {
    if (this.isPanelVisible()) this.focusAiPanelOnNarrowLayout()
  }

  setPanelVisibility (shouldShow) {
    const el = document.getElementById('ai-panel')
    if (!el) return
    if (shouldShow) {
      this.focusAiPanelOnNarrowLayout()
    } else {
      el.dataset.previousWidth = el.style.width || `${el.getBoundingClientRect().width}px` || '340px'
    }
    el.style.display = shouldShow ? 'flex' : 'none'
    el.style.minWidth = shouldShow ? '340px' : '0px'
    el.style.width = shouldShow ? (el.dataset.previousWidth || '340px') : '0px'
    const previousSibling = el.previousElementSibling
    if (previousSibling) previousSibling.style.display = shouldShow ? 'block' : 'none'
    this.aiPanelvisible = shouldShow
    if (this._codeReaderModule) this.renderCodeReader()
    else if (shouldShow) this.ensureCodeReader().catch(() => {})
    this.emit('aiPluginClosed', !shouldShow)
  }

  async conceal () {
    if (this.isPanelVisible()) this.setPanelVisibility(false)
  }

  // Reveal the panel and push a ready-made prompt into the chat. Loading the
  // chunk resolves before Chat's async componentDidMount has necessarily
  // subscribed to plugin events, so wait for its readiness callback rather
  // than relying on an arbitrary delay that can lose the first prompt.
  async ask (prompt, source) {
    if (!prompt) return
    try {
      await this.reveal()
    } catch (error) {
      return
    }
    if (!await this.waitForCodeReaderReady()) return
    this.events.emit('injectPrompt', { prompt, source })
  }

  async getTaskReadiness () {
    if (typeof this._getAITaskReadinessFn !== 'function') {
      return {
        hasKey: false,
        hasModel: false,
        aiModelVendor: '',
        workspaceActionsEnabled: false,
        toolProtocolSupported: false,
        panelReady: false
      }
    }
    return { ...this._getAITaskReadinessFn(), panelReady: true }
  }

  // Home and Deploy pass only a registry id plus bounded context. Chat rebuilds
  // the canonical prompt and enters its normal Task Controller; this method
  // never calls a model or executes a tool by itself.
  async startTask ({ entryId, source = 'home', context = {}, runtimeContext = {} } = {}) {
    let module
    try {
      module = await this.ensureCodeReader()
    } catch (error) {
      return { ok: false, code: 'AI_PANEL_LOAD_FAILED', summary: 'AI Assistant could not load.', userAction: 'Check your connection and retry.' }
    }
    const entry = module.getAITaskEntry(entryId)
    if (!entry) return { ok: false, code: 'INVALID_ENTRY', summary: 'This AI task entry is unavailable.', userAction: 'Reload TronIDE and choose a supported task card.' }
    await this.reveal()
    if (!await this.waitForCodeReaderReady()) {
      return { ok: false, code: 'AI_PANEL_NOT_READY', summary: 'AI Assistant is still starting.', userAction: 'Wait a moment and retry.' }
    }
    const readiness = await this.getTaskReadiness()
    const issue = module.getAITaskEntryReadinessIssue(entry, readiness, runtimeContext)
    if (issue) {
      if (typeof this._showAiSettingsFn === 'function') this._showAiSettingsFn(joinUiMessages([uiMessage(issue.summaryKey || issue.summary, issue.summaryValues || {}), uiMessage(issue.userAction)]))
      return issue
    }
    setTimeout(() => {
      this.events.emit('injectTask', { entryId: entry.id, source, context, runtimeContext })
    }, 0)
    return { ok: true, code: 'OK', entryId: entry.id, title: entry.title }
  }

  async explainError ({ message, file, line, code } = {}) {
    const location = file ? `${file}${line ? `:${line}` : ''}` : ''
    let prompt = 'Explain this Solidity compiler error and how to fix it'
    if (location) prompt += ` (at ${location})`
    prompt += `:\n\n${message || ''}`
    if (code) prompt += `\n\nRelevant code:\n${code}`
    return this.ask(prompt, { diagnostic: message, file, content: code })
  }

  // Run an AI completion INSIDE the panel and return only the text. The key
  // never crosses the plugin RPC boundary (the mounted Chat holds it and does
  // the request via _aiCompleteFn). Returns '' when the panel was never opened
  // or no key is set. The editor's completer / inline-`//` use this.
  async aiComplete ({ prefix, suffix, maxTokens, source } = {}) {
    if (typeof this._aiCompleteFn === 'function') return this._aiCompleteFn({ prefix, suffix, maxTokens, source })
    return ''
  }

  // Non-secret: whether a key is set, so callers can show a "set a key" hint.
  async hasAiKey () {
    return typeof this._hasAiKeyFn === 'function' ? !!this._hasAiKeyFn() : false
  }

  async explainContract ({ code, file } = {}) {
    if (!code) return
    const header = file ? `Explain the following Solidity contract (${file}). ` : 'Explain the following Solidity contract. '
    const prompt = `${header}Describe what it does, its main functions, and call out any obvious risks:\n\n${code}`
    return this.ask(prompt, { file, content: code })
  }

  async hide () {
    this.setPanelVisibility(!this.isPanelVisible())
  }

  render () {
    const el = yo`
      <div class=${css.pluginsContainer} data-id="aiPanelPluginsContainer">
        ${this.view}
      </div>`
    this.aiPanelEl = el
    this.renderCodeReaderStatus()
    this.scheduleCodeReaderLoad()
    window.requestAnimationFrame(this.reconcileNarrowLayout)
    return el
  }
}
