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

import { Plugin } from '@remixproject/engine'
const { html: yo, i18nText, bindAttribute } = require('../../../../../libs/remix-ui/i18n/dom')
const $ = require('jquery')
const EventEmitter = require('events')
const globalRegistry = require('../../global/registry')
const csjs = require('csjs-inject')
const helper = require('../../lib/helper')
const tooltip = require('../ui/tooltip')
const modalDialogCustom = require('../ui/modal-dialog-custom')
const { isBuiltinPanel } = require('../../../../../libs/remix-ui/i18n/builtin-panels')
const { uiMessage, t } = require('../../../../../libs/remix-ui/i18n')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const localizedTabTitles = new WeakMap()
require('remix-tabs')

const css = csjs`
  .remix_tabs{
    height: 32px;
    width: calc(100% - 84px);
  }
  .remix_tabs div[title]{
    display: flex;
  }
  .remix_tabs > div{
    position: absolute;
  }
  [data-title] {
    position: relative;
    cursor: pointer;
  }
  [data-id="tabProxyCompileCurrent"] {
    min-width: 28px;
  }
  [data-id="tabProxyCompileCurrent"].disabled {
    cursor: not-allowed;
    opacity: 0.38;
    pointer-events: auto;
  }
  [data-id="tabProxyZoomIn"]::after { /* Targeting zoom-in specifically */
    content: attr(data-title);
    position: absolute;
    top: 100%;
    left: 50%;
    transform: translateX(-50%) translateY(5px);
    background-color: #333;
    color: #fff;
    padding: 5px 8px;
    border-radius: 4px;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    transition: opacity 0.3s ease, transform 0.3s ease, visibility 0.3s ease;
    z-index: 1000;
    pointer-events: none;
  }
  [data-id="tabProxyZoomIn"]:hover::after {
    opacity: 1;
    visibility: visible;
    transform: translateX(-50%) translateY(0);
  }
  [data-id="tabProxyZoomOut"]::after {
    content: attr(data-title); /* Make sure content is explicitly set */
    position: absolute;
    top: 100%;
    left: 0; /* Position to the left edge of the parent */
    transform: translateX(0) translateY(5px); /* No horizontal transform, just move down */
    background-color: #333; /* Inherit or set explicitly */
    color: #fff;
    padding: 5px 8px;
    border-radius: 4px;
    white-space: nowrap;
    opacity: 0;
    visibility: hidden;
    transition: opacity 0.3s ease, transform 0.3s ease, visibility 0.3s ease;
    z-index: 1000;
    pointer-events: none;
  }
  [data-id="tabProxyZoomOut"]:hover::after {
    opacity: 1;
    visibility: visible;
    transform: translateX(0) translateY(0);
  }
`

const profile = {
  name: 'tabs',
  methods: ['focus'],
  kind: 'other'
}

// @todo(#650) Merge this with MainPanel into one plugin
export class TabProxy extends Plugin {
  constructor (fileManager, editor, appManager) {
    super(profile)
    this.event = new EventEmitter()
    this.fileManager = fileManager
    this.appManager = appManager
    this.editor = editor
    this.data = {}
    this._view = {}
    this._handlers = {}
    this._pendingTabCloses = new Set()
    this.loadedTabs = []
    this.injectTabStyles()

    globalRegistry.get('themeModule').api.events.on('themeChanged', (theme) => {
    // update invert for all icons
      this.updateImgStyles()
    })

    fileManager.events.on('filesAllClosed', () => {
      const active = this._view.filetabs.active
      if (active && this.appManager.profiles[active] && active !== 'home') return
      this.call('manager', 'activatePlugin', 'home')
      this._view.filetabs.active = 'home'
      this.updateCompileButtonState()
    })

    fileManager.events.on('fileRemoved', (name) => {
      const workspace = this.fileManager.currentWorkspace()
      workspace ? this.removeTab(workspace + '/' + name) : this.removeTab(this.fileManager.mode + '/' + name)
    })

    fileManager.events.on('fileClosed', (name) => {
      const workspace = this.fileManager.currentWorkspace()

      const tab = workspace ? workspace + '/' + name : this.fileManager.mode + '/' + name
      this.removeTab(tab, { preserveInactiveEditor: true })
    })

    fileManager.events.on('currentFileChanged', (file) => {
      const workspace = this.fileManager.currentWorkspace()

      if (workspace) {
        const workspacePath = workspace + '/' + file

        if (this._handlers[workspacePath]) {
          this._view.filetabs.activateTab(workspacePath)
          // Programmatic restoration does not emit the tabActivated UI event.
          this.updateCompileButtonState()
          return
        }
        this.addTab(workspacePath, '', () => {
          this.fileManager.open(file)
          this.event.emit('openFile', file)
        },
        () => {
          this.fileManager.closeFile(file)
          this.event.emit('closeFile', file)
        })
      } else {
        const path = this.fileManager.mode + '/' + file

        if (this._handlers[path]) {
          this._view.filetabs.activateTab(path)
          this.updateCompileButtonState()
          return
        }
        this.addTab(path, '', () => {
          this.fileManager.open(file)
          this.event.emit('openFile', file)
        },
        () => {
          this.fileManager.closeFile(file)
          this.event.emit('closeFile', file)
        })
      }
    })

    fileManager.events.on('fileRenamed', (oldName, newName, isFolder) => {
      const workspace = this.fileManager.currentWorkspace()
      const root = workspace || this.fileManager.mode
      const oldPrefix = root + '/' + oldName
      const newPrefix = root + '/' + newName

      if (isFolder) {
        for (const tab of [...this.loadedTabs]) {
          if (tab.name.indexOf(oldPrefix + '/') === 0) {
            const newTabName = newPrefix + tab.name.slice(oldPrefix.length)
            this.renameTab(tab.name, newTabName)
          }
        }
        return
      }

      // should change the tab title too
      this.renameTab(oldPrefix, newPrefix)
    })

    appManager.event.on('activate', ({ name, location, displayName, icon }) => {
      if (location === 'mainPanel') {
        this.addTab(
          name,
          displayName,
          () => this.event.emit('switchApp', name),
          () => {
            this.event.emit('closeApp', name)
            this.call('manager', 'deactivatePlugin', name)
          },
          icon
        )
        this.switchTab(name)
      }
    })

    appManager.event.on('deactivate', (profile) => {
      this.removeTab(profile.name)
    })
  }

  alignTabsDropdown (dropdownToggle) {
    requestAnimationFrame(() => {
      const dropdownMenu = this._view.filetabs?.querySelector('#dropdownMenu')
      if (!dropdownToggle || !dropdownMenu) return

      const dropdownCaret = dropdownToggle.querySelector('.dropdownCaret') || dropdownToggle
      const rect = dropdownCaret.getBoundingClientRect()
      dropdownMenu.style.top = `${rect.bottom + 4}px`
      dropdownMenu.style.left = `${rect.right - dropdownMenu.offsetWidth}px`
      dropdownMenu.style.right = 'auto'
    })
  }

  injectTabStyles () {
    const styleId = 'custom-remix-tabs-styles'
    if (document.getElementById(styleId)) {
      return
    }

    const customCss = `
      .${css.remix_tabs}:not(.active) div:hover .close {
        visibility: visible;
      }
      .${css.remix_tabs} .header {
        align-items: center !important;
        height: 32px !important;
      }
      .${css.remix_tabs} remix-tab.nav-link {
        align-items: center !important;
        display: inline-flex !important;
        height: 32px !important;
        margin-top: 0 !important;
        min-height: 32px !important;
        padding-bottom: 0 !important;
        padding-top: 0 !important;
      }
      .${css.remix_tabs} remix-tab.nav-link > div[title] {
        align-items: center !important;
        display: inline-flex !important;
        height: 32px !important;
      }
      .${css.remix_tabs} remix-tab.nav-link .title {
        color: var(--ai-title, inherit);
      }
      .${css.remix_tabs} remix-tab.nav-link.active,
      .${css.remix_tabs} remix-tab.nav-link.active:hover,
      .${css.remix_tabs} remix-tab.nav-link.active:focus {
        background: var(--ai-top-bg);
        box-shadow: inset 0 2px 0 var(--ai-title);
      }
      .${css.remix_tabs} .dropdownCaret {
        background: var(--ai-top-bg);
        color: var(--ai-title, inherit);
      }
      .${css.remix_tabs} .dropdownCaret .text-dark {
        color: inherit !important;
      }
      .${css.remix_tabs} .dropdown {
        align-items: center !important;
        display: flex !important;
        height: 32px !important;
        padding-bottom: 0 !important;
        padding-top: 0 !important;
        position: absolute !important;
        right: 6px !important;
        top: 0 !important;
        z-index: 110 !important;
      }
      .${css.remix_tabs}.tabs-empty .dropdown,
      .${css.remix_tabs}.tabs-empty #dropdownMenu {
        display: none !important;
      }
      .${css.remix_tabs} #dropdownMenu.tabList {
        min-width: 142px;
        max-width: 220px;
        padding: 2px 0 4px;
        border: 1px solid var(--secondary);
        box-shadow: 0 6px 16px rgba(0, 0, 0, .12);
        z-index: 109 !important;
      }
      .${css.remix_tabs} #dropdownMenu .listItems {
        display: block;
        padding: 6px 14px 6px 18px !important;
        border: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--ai-title, inherit);
      }
      .${css.remix_tabs} #dropdownMenu .listItems.active {
        background: var(--ai-top-bg);
        box-shadow: inset 3px 0 0 var(--ai-title);
        font-weight: 600;
      }
    `

    const styleElement = document.createElement('style')
    styleElement.id = styleId
    styleElement.type = 'text/css'
    if (styleElement.styleSheet) {
      styleElement.styleSheet.cssText = customCss
    } else {
      styleElement.appendChild(document.createTextNode(customCss))
    }
    document.head.appendChild(styleElement)
  }

  applyTabAlignmentStyles () {
    const styleId = 'custom-remix-tabs-alignment-styles'
    const filetabs = this._view.filetabs
    if (!filetabs) return false
    const root = filetabs.shadowRoot || filetabs

    const customCss = `
      .header { align-items: flex-end !important; }
      remix-tab.nav-link {
        align-items: center !important;
        box-sizing: border-box;
        display: inline-flex !important;
        min-height: 38px;
        padding-bottom: 0 !important;
        padding-top: 0 !important;
      }
    `

    if (!root.querySelector(`#${styleId}`)) {
      const styleElement = document.createElement('style')
      styleElement.id = styleId
      styleElement.type = 'text/css'
      styleElement.appendChild(document.createTextNode(customCss))
      root.appendChild(styleElement)
    }

    const tabList = root.querySelector('.header')
    if (tabList) {
      // remix-tabs renders a close control beside every file selector and a
      // dropdown in the same header. That structure is not a conforming ARIA
      // tablist (a role=tab also makes its interactive descendants
      // presentational). Expose the real interaction model as a toolbar of
      // independent Open/Close buttons instead of advertising invalid tabs.
      tabList.setAttribute('role', 'toolbar')
      bindAttribute(tabList, 'aria-label', 'Open editor tabs')
    }

    for (const tab of root.querySelectorAll('remix-tab.nav-link')) {
      const content = tab.querySelector('div[title]')
      const title = tab.querySelector('.title')
      const close = tab.querySelector('.close')
      const icon = tab.querySelector('i, img.iconImage')
      const active = tab.hasAttribute('active') || tab.classList.contains('active')
      const profile = isBuiltinPanel(tab.id) && this.appManager.profiles[tab.id]
      const displayName = profile && (profile.displayName || profile.name)
      const label = profile ? uiMessage(displayName) : (title && title.textContent ? title.textContent : tab.id || 'editor tab').trim()
      const tabName = t(label)
      const binding = title && localizedTabTitles.get(title)
      if (profile) {
        // English text can already match the label without being subscribed.
        // Keep the bound node stable across alignment passes and locale changes.
        if (title && (!binding || binding.key !== displayName || binding.node.parentNode !== title || title.textContent !== tabName)) {
          const node = i18nText(label)
          localizedTabTitles.set(title, { key: displayName, node })
          title.replaceChildren(node)
        }
      } else if (binding) {
        localizedTabTitles.delete(title)
        title.replaceChildren(label)
      }
      if (content) bindAttribute(content, 'title', uiMessage('{name}', { name: label }))
      Object.assign(tab.style, { alignItems: 'center', display: 'inline-flex', minHeight: '38px', paddingBottom: '0', paddingTop: '0' })
      if (content) Object.assign(content.style, { alignItems: 'center', display: 'inline-flex', height: '100%', minHeight: '38px' })
      tab.setAttribute('role', 'presentation')
      tab.removeAttribute('tabindex')
      if (title) {
        Object.assign(title.style, { alignItems: 'center', display: 'inline-flex', lineHeight: '1', marginBottom: '0', marginTop: '0', paddingBottom: '0', paddingTop: '0', transform: 'translateY(-2px)' })
        title.setAttribute('role', 'button')
        title.setAttribute('aria-pressed', active ? 'true' : 'false')
        title.removeAttribute('aria-selected')
        bindAttribute(title, 'aria-label', uiMessage('{name}', { name: label }))
        title.setAttribute('tabindex', active ? '0' : '-1')
        if (!title.dataset.tronideKeyboardBound) {
          title.dataset.tronideKeyboardBound = 'true'
          title.addEventListener('keydown', (event) => this.onEditorTabKeydown(event, tab))
        }
      }
      if (close) {
        Object.assign(close.style, { alignItems: 'center', display: 'inline-flex', lineHeight: '1', marginBottom: '0', marginTop: '0', paddingTop: '0', transform: 'translateY(-2px)' })
        close.setAttribute('role', 'button')
        close.setAttribute('tabindex', '0')
        bindAttribute(close, 'aria-label', uiMessage('Close {name}', { name: label }))
        bindAttribute(close, 'title', uiMessage('Close {name}', { name: label }))
        if (!close.dataset.tronideKeyboardBound) {
          close.dataset.tronideKeyboardBound = 'true'
          close.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            event.stopPropagation()
            close.click()
          })
        }
      }
      if (icon && icon.tagName === 'IMG') {
        icon.setAttribute('alt', '')
        icon.setAttribute('aria-hidden', 'true')
      }
      if (icon) Object.assign(icon.style, { alignItems: 'center', display: 'inline-flex', lineHeight: '1', marginBottom: '0', marginTop: '0', transform: 'translateY(-1px)' })
    }

    this.observeTabAlignment()
    this.keepActiveTabVisible()
    return true
  }

  keepActiveTabVisible () {
    const tabs = this._view.filetabs
    const root = tabs && (tabs.shadowRoot || tabs)
    const header = root && root.querySelector('.header')
    const active = header && [...header.querySelectorAll('remix-tab')].find(tab => tab.id === tabs.active)
    if (!active || !header.clientWidth) return
    const bounds = header.getBoundingClientRect()
    const rect = active.getBoundingClientRect()
    // Scroll only the clipped header, never the editor/page or keyboard focus.
    header.scrollTop += rect.top - bounds.top
    if (rect.left < bounds.left) header.scrollLeft += rect.left - bounds.left
    else if (rect.right > bounds.right) header.scrollLeft += rect.right - bounds.right
  }

  observeTabAlignment () {
    const filetabs = this._view.filetabs
    if (!filetabs || this._tabAlignmentObserver) return
    const root = filetabs.shadowRoot || filetabs
    this._tabAlignmentObserver = new MutationObserver(() => this.scheduleTabAlignmentStyles())
    this._tabAlignmentObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['active', 'class'] })
    if (typeof ResizeObserver !== 'undefined') {
      this._tabResizeObserver = new ResizeObserver(() => this.keepActiveTabVisible())
      this._tabResizeObserver.observe(filetabs)
    }
  }

  onEditorTabKeydown (event, tab) {
    if (!event || !tab) return
    const filetabs = this._view.filetabs
    const root = filetabs && (filetabs.shadowRoot || filetabs)
    if (!root) return
    const tabs = Array.from(root.querySelectorAll('remix-tab.nav-link'))
    const index = tabs.indexOf(tab)
    if (index < 0) return
    let next = null
    if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length]
    else if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length]
    else if (event.key === 'Home') next = tabs[0]
    else if (event.key === 'End') next = tabs[tabs.length - 1]
    else if (event.key === 'Enter' || event.key === ' ') next = tab
    if (!next) return
    event.preventDefault()
    this.notifyCurrentTab(next)
    filetabs.sendActivateEvent(next.id)
    this.scheduleTabAlignmentStyles()
    window.requestAnimationFrame(() => {
      const nextTitle = next.querySelector('.title')
      if (nextTitle) nextTitle.focus()
    })
  }

  notifyCurrentTab (tab) {
    const title = tab && tab.querySelector('.title')
    if (title && (tab.hasAttribute('active') || tab.classList.contains('active'))) {
      tooltip(uiMessage('Already viewing {tab}.', { tab: title.textContent.trim() }))
    }
  }

  scheduleTabAlignmentStyles (attempt = 0) {
    if (typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      const applied = this.applyTabAlignmentStyles()
      if (attempt >= 8) return
      if (applied && attempt >= 2) return
      window.setTimeout(() => this.scheduleTabAlignmentStyles(attempt + 1), 25)
    })
  }

  focus (name) {
    this.event.emit('switchApp', name)
    this._view.filetabs.activateTab(name)
    this.updateTabsEmptyState()
  }

  updateImgStyles () {
    const images = this._view.filetabs.getElementsByClassName('iconImage')
    for (const element of images) {
      globalRegistry.get('themeModule').api.fixInvert(element)
    };
  }

  switchTab (tabName) {
    if (this._handlers[tabName]) {
      this._handlers[tabName].switchTo()
      this._view.filetabs.activateTab(tabName)
      this.updateTabsEmptyState()
    }
  }

  switchNextTab () {
    const active = this._view.filetabs.active
    if (active && this._handlers[active]) {
      const handlers = Object.keys(this._handlers)
      let i = handlers.indexOf(active)
      if (i >= 0) {
        i = handlers[i + 1] ? i + 1 : 0
        this.switchTab(handlers[i])
      }
    }
  }

  switchPreviousTab () {
    const active = this._view.filetabs.active
    if (active && this._handlers[active]) {
      const handlers = Object.keys(this._handlers)
      let i = handlers.indexOf(active)
      if (i >= 0) {
        i = handlers[i - 1] ? i - 1 : handlers.length - 1
        this.switchTab(handlers[i])
      }
    }
  }

  switchToActiveTab () {
    const active = this._view.filetabs.active
    if (active && this._handlers[active]) {
      this.switchTab(active)
    }
  }

  renameTab (oldName, newName) {
    // Renaming a tree item must not create a tab for an unopened file.
    if (!this._handlers[oldName]) return
    const active = this._view.filetabs.active
    // Tab IDs include the workspace; fileManager paths do not. Passing the
    // tab ID back to open() emits a second, workspace-prefixed tab on rename.
    const root = this.fileManager.currentWorkspace() || this.fileManager.mode
    const file = newName.startsWith(root + '/') ? newName.slice(root.length + 1) : newName
    this.addTab(newName, '', () => {
      this.fileManager.open(file)
      this.event.emit('openFile', file)
    },
    () => {
      this.fileManager.closeFile(file)
      this.event.emit('closeFile', file)
    })
    if (active && active !== oldName) {
      // remix-tabs.addTab selects its new tab. Restore only the tab highlight
      // before removing the old one; reopening the unrelated active editor
      // would unnecessarily replace its in-progress session.
      this._view.filetabs.activateTab(active)
      this._view.filetabs.removeTab(oldName)
      delete this._handlers[oldName]
      this.loadedTabs = this.loadedTabs.filter(tab => tab.name !== oldName)
      this.updateImgStyles()
      this.updateTabsEmptyState()
      return
    }
    this.removeTab(oldName)
  }

  addTab (name, title, switchTo, close, icon) {
    if (this._handlers[name]) return

    var slash = name.split('/')
    const tabPath = slash.reverse()
    const tempTitle = []

    if (!title) {
      for (let i = 0; i < tabPath.length; i++) {
        tempTitle.push(tabPath[i])
        const formatPath = [...tempTitle].reverse()
        const index = this.loadedTabs.findIndex(({ title }) => title === formatPath.join('/'))

        if (index === -1) {
          title = formatPath.join('/')
          const titleLength = formatPath.length
          this.loadedTabs.push({
            name,
            title
          })
          formatPath.shift()
          if (formatPath.length > 0) {
            const duplicateTabName = this.loadedTabs.find(({ title }) => title === formatPath.join('/')).name
            const duplicateTabPath = duplicateTabName.split('/')
            const duplicateTabFormatPath = [...duplicateTabPath].reverse()
            const duplicateTabTitle = duplicateTabFormatPath.slice(0, titleLength).reverse().join('/')

            this.loadedTabs.push({
              name: duplicateTabName,
              title: duplicateTabTitle
            })
            this._view.filetabs.removeTab(duplicateTabName)
            this._view.filetabs.addTab({
              id: duplicateTabName,
              title: duplicateTabTitle,
              icon,
              tooltip: duplicateTabName,
              iconClass: helper.getPathIcon(duplicateTabName)
            })
            this.scheduleTabAlignmentStyles()
          }
          break
        }
      }
    } else {
      this.loadedTabs.push({
        name,
        title
      })
    }

    this._view.filetabs.addTab({
      id: name,
      title,
      icon,
      tooltip: name,
      iconClass: helper.getPathIcon(name)
    })
    this.scheduleTabAlignmentStyles()
    this.updateImgStyles()
    this.updateTabsEmptyState()
    this._handlers[name] = { switchTo, close }
  }

  removeTab (name, { preserveInactiveEditor = false } = {}) {
    const wasActive = this._view.filetabs.active === name
    this._view.filetabs.removeTab(name)
    delete this._handlers[name]
    if (!preserveInactiveEditor || wasActive) this.switchToActiveTab()
    this.loadedTabs = this.loadedTabs.filter(tab => tab.name !== name)
    this.updateImgStyles()
    this.updateTabsEmptyState()
  }

  updateTabsEmptyState () {
    if (!this._view.filetabs) return
    const isEmpty = !this._view.filetabs.tabs || this._view.filetabs.tabs.length === 0
    const isHomeOnly = this._view.filetabs.tabs && this._view.filetabs.tabs.length === 1 && this._view.filetabs.active === 'home'
    this._view.filetabs.classList.toggle('tabs-empty', isEmpty)
    if (this._view.tabs) this._view.tabs.classList.toggle('tab-proxy-home-only', isHomeOnly)
    this.updateTabCountLabel()
    this.updateCompileButtonState()
  }

  updateTabCountLabel () {
    if (!this._view.filetabs || typeof window === 'undefined') return
    window.requestAnimationFrame(() => {
      const count = this._view.filetabs.tabs ? this._view.filetabs.tabs.length : 0
      const dropdownCaret = this._view.filetabs.querySelector('.dropdownCaret')
      if (!dropdownCaret) return
      for (const child of [...dropdownCaret.childNodes]) {
        if (child.nodeType === window.Node.TEXT_NODE) dropdownCaret.removeChild(child)
      }
      dropdownCaret.insertBefore(i18nText(uiMessage(count === 1 ? '{count} tab ' : '{count} tabs ', { count })), dropdownCaret.firstChild)
    })
  }

  addHandler (type, fn) {
    this.handlers[type] = fn
  }

  onZoomOut () {
    this.editor.editorFontSize(-1)
  }

  onZoomIn () {
    this.editor.editorFontSize(1)
  }

  getActiveSolidityFile () {
    const activeTab = this._view.filetabs && this._view.filetabs.active
    const prefix = this.fileManager.currentWorkspace() || this.fileManager.mode
    if (!prefix || !activeTab || !activeTab.startsWith(prefix + '/')) return ''
    const file = activeTab.slice(prefix.length + 1)
    return file && /\.(sol|yul)$/i.test(file) ? file : ''
  }

  updateCompileButtonState () {
    if (!this._view.compileButton) return
    const file = this.getActiveSolidityFile()
    this._view.compileButton.classList.toggle('disabled', !file)
    this._view.compileButton.disabled = !file
    this._view.compileButton.setAttribute('aria-disabled', file ? 'false' : 'true')
    const label = file ? uiMessage('Compile {file}', { file }) : uiMessage('Open a .sol or .yul tab to compile')
    bindAttribute(this._view.compileButton, 'title', label)
    bindAttribute(this._view.compileButton, 'aria-label', label)
    this._view.compileButton.setAttribute('data-title', file ? `Compile ${file}` : 'Open a .sol or .yul tab to compile')
  }

  async onCompileCurrentFile () {
    const file = this.getActiveSolidityFile()
    if (!file) return
    const workspace = this.fileManager.currentWorkspace()
    const mode = this.fileManager.mode
    const ensureCurrent = () => {
      if (workspace !== this.fileManager.currentWorkspace() || mode !== this.fileManager.mode || file !== this.getActiveSolidityFile()) {
        throw uiError('Compilation or workspace changed. Try again with the current contract.')
      }
    }
    await this.appManager.activatePlugin(['solidity'])
    ensureCurrent()
    // The compiler reads persisted files. Wait for the explicit save, including
    // provider failures, rather than racing the editor's debounced autosave.
    await this.fileManager.saveCurrentFileChecked()
    ensureCurrent()
    await this.call('solidity', 'compile', file)
  }

  fileForTab (name) {
    const root = this.fileManager.currentWorkspace() || this.fileManager.mode
    return root && typeof name === 'string' && name.startsWith(root + '/') ? name.slice(root.length + 1) : ''
  }

  async closeTab (name) {
    const handler = this._handlers[name]
    if (!handler || this._pendingTabCloses.has(name)) return false
    this._pendingTabCloses.add(name)
    try {
      const file = this.fileForTab(name)
      if (file) {
        const wasCurrent = file === this.fileManager.currentFile()
        const workspace = this.fileManager.currentWorkspace()
        const mode = this.fileManager.mode
        const provider = this.fileManager.fileProviderOf(file)
        const context = provider?.captureMutationContext?.()
        const content = this.editor.get(file)
        const ensureCurrent = () => {
          const currentContext = provider?.captureMutationContext?.()
          if (this._handlers[name] !== handler || workspace !== this.fileManager.currentWorkspace() || mode !== this.fileManager.mode ||
            provider !== this.fileManager.fileProviderOf(file) || (wasCurrent && (file !== this.fileManager.currentFile() || file !== this.editor.current())) ||
            content !== this.editor.get(file) || (context && (context.workspace !== currentContext?.workspace || context.generation !== currentContext?.generation))) {
            throw uiError('The file or editor changed while saving. Retry closing the tab.')
          }
        }
        // This is a native user action, not a plugin request. Do not inherit
        // an unrelated engine currentRequest while inspecting Review state.
        const review = this.fileManager._getReviewModeState()
        ensureCurrent()
        if (wasCurrent && !review.enabled && !provider?.isReadOnly(file)) {
          await this.fileManager.saveCurrentFileChecked()
        } else if (content !== undefined && content !== null) {
          // Entering Review does not flush existing typing. Clean protected
          // or inactive tabs may close, but never discard a retained buffer
          // or write it through a read-only provider to make closure succeed.
          const saved = await new Promise((resolve, reject) => {
            provider.get(file, (error, value) => error ? reject(error) : resolve(value))
          })
          if (saved !== content) throw uiError('This file has unsaved changes. Save or copy your edits before closing it.')
        }
        // A durable ACK can arrive after more typing or a workspace switch.
        // Keep that newer session instead of closing it with the older save.
        ensureCurrent()
        // A checked close has no remaining draft. Path-only Ace sessions must
        // not outlive their tab and later masquerade as another workspace's
        // same-named file (notably after edit/undo followed by Review).
        this.editor.discard(file)
      }
      handler.close()
      this.event.emit('tabCountChanged', this._view.filetabs.tabs.length)
      this.updateTabsEmptyState()
      return true
    } catch (error) {
      modalDialogCustom.alert(uiMessage('File kept open'), yo`<div>
        <p>${i18nText(uiErrorMessage(error))}</p>
        <p>${i18nText('Save or retry, then close the tab again.')}</p>
      </div>`)
      return false
    } finally {
      this._pendingTabCloses.delete(name)
    }
  }

  renderTabsbar () {
    this._tabAlignmentObserver?.disconnect()
    this._tabAlignmentObserver = null
    this._tabResizeObserver?.disconnect()
    this._view.filetabs = yo`<remix-tabs class=${css.remix_tabs}></remix-tabs>`
    this.scheduleTabAlignmentStyles()
    this.updateTabsEmptyState()
    // remix-tabs removes the element before emitting tabClosed. Capture its
    // child's non-bubbling closed event before the component's target listener
    // so pointer and keyboard closes share the same pre-removal save barrier.
    this._view.filetabs.addEventListener('closed', (event) => {
      if (!this.fileForTab(event.detail) || !this._handlers[event.detail]) return
      event.stopPropagation()
      this.closeTab(event.detail)
    }, true)
    this._view.filetabs.addEventListener('tabClosed', (event) => {
      if (this._handlers[event.detail]) this._handlers[event.detail].close()
      this.event.emit('tabCountChanged', this._view.filetabs.tabs.length)
      this.updateTabsEmptyState()
    })
    this._view.filetabs.addEventListener('tabActivated', (event) => {
      if (this._handlers[event.detail]) this._handlers[event.detail].switchTo()
      this.event.emit('tabCountChanged', this._view.filetabs.tabs.length)
      this.updateTabsEmptyState()
    })
    this._view.filetabs.addEventListener('click', (event) => {
      // Capture the selection before remix-tabs activates the clicked tab.
      // Keep its normal focus/navigation behavior, but acknowledge a no-op.
      const title = event.target.closest('.title')
      const tab = title && title.closest('remix-tab')
      this.notifyCurrentTab(tab)
      const dropdownToggle = event.target.closest('.dropdown')
      if (dropdownToggle) this.alignTabsDropdown(dropdownToggle)
    }, true)

    this._view.filetabs.canAdd = false

    this._view.compileButton = yo`
      <button type="button" disabled
        data-id="tabProxyCompileCurrent"
        class="btn btn-sm px-1 fas fa-play text-dark disabled"
        aria-disabled="true"
        onclick=${() => this.onCompileCurrentFile().catch(error => modalDialogCustom.alert(uiMessage('Compilation failed...'), uiErrorMessage(error)))}
        data-i18n-data-title="Open a .sol or .yul tab to compile" data-title="Open a .sol or .yul tab to compile"
        title="Open a .sol or .yul tab to compile">
      </button>
    `

    const zoomBtns = yo`
      <div class="d-flex flex-row justify-content-center align-items-center">
        ${this._view.compileButton}
        <button type="button" data-id="tabProxyZoomOut" class="btn btn-sm px-1 fas fa-search-minus text-dark" onclick=${() => this.onZoomOut()} data-i18n-data-title="Zoom out" data-title="Zoom out" data-i18n-aria-label="Zoom out" aria-label="Zoom out"></button>
        <button type="button" data-id="tabProxyZoomIn" class="btn btn-sm px-1 fas fa-search-plus text-dark" onclick=${() => this.onZoomIn()} data-i18n-data-title="Zoom in" data-title="Zoom in" data-i18n-aria-label="Zoom in" aria-label="Zoom in"></button>
      </div>
    `

    // @todo(#2492) remove style after the mainPanel layout fix.
    this._view.tabs = yo`
      <div style="align-items: center; display: flex; height: 32px; max-height: 32px; overflow: visible; position: relative;">
        ${zoomBtns}
        ${this._view.filetabs}
      </div>
    `
    this.updateTabsEmptyState()
    this.updateCompileButtonState()

    // tabs
    var $filesEl = $(this._view.filetabs)

    // Switch tab
    var self = this
    $filesEl.on('click', '.file:not(.active)', function (ev) {
      ev.preventDefault()
      var name = $(this).find('.name').text()
      self._handlers[name].switchTo()
      return false
    })

    // Remove current tab
    $filesEl.on('click', '.file .remove', function (ev) {
      ev.preventDefault()
      var name = $(this).parent().find('.name').text()
      self.closeTab(name)
      return false
    })

    return this._view.tabs
  }
}
