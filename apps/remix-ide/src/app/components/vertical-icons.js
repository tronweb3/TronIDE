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

import * as packageJson from '../../../../../package.json'
import { basicLogo } from '../ui/svgLogo'
const { isUiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')
const { isBuiltinPanel } = require('../../../../../libs/remix-ui/i18n/builtin-panels')
const { html: yo, i18nText, bindAttribute } = require('../../../../../libs/remix-ui/i18n/dom')
var csjs = require('csjs-inject')
var helper = require('../../lib/helper')
const globalRegistry = require('../../global/registry')
const contextMenu = require('../ui/contextMenu')
const { Plugin } = require('@remixproject/engine')
const EventEmitter = require('events')
let VERTICALMENU_HANDLE

const profile = {
  name: 'menuicons',
  displayName: 'Vertical Icons',
  description: '',
  version: packageJson.version,
  methods: ['select', 'toggle']
}

// TODO merge with side-panel.js. VerticalIcons should not be a plugin
export class VerticalIcons extends Plugin {
  constructor (appManager) {
    super(profile)
    this.events = new EventEmitter()
    this.appManager = appManager
    this.icons = {}
    this.iconKind = {}
    this.iconStatus = {}

    const themeModule = globalRegistry.get('themeModule').api
    themeModule.events.on('themeChanged', (theme) => {
      this.onThemeChanged(theme.quality)
    })
  }

  linkContent (profile, options = {}) {
    if (!profile.icon) return
    this.addIcon(profile)
    if (!options.skipStatusListener) this.listenOnStatus(profile)
  }

  unlinkContent (profile) {
    this.removeIcon(profile)
  }

  listenOnStatus (profile) {
    // the list of supported keys. 'none' will remove the status
    const keys = ['edited', 'succeed', 'none', 'loading', 'failed', '200+']
    const types = ['error', 'warning', 'success', 'info', '']
    const fn = (status) => {
      if (!types.includes(status.type) && status.type) throw new Error(`type should be ${keys.join()}`)
      if (status.key === undefined) throw new Error('status key should be defined')

      if (typeof status.key === 'string' && (!keys.includes(status.key)) && !/^\d\+?$/.test(status.key)) {
        throw new Error('key should contain either number, result count, or ' + keys.join())
      }
      this.setIconStatus(profile.name, status)
    }
    this.iconStatus[profile.name] = fn
    this.on(profile.name, 'statusChanged', this.iconStatus[profile.name])
  }

  /**
   * Add an icon to the map
   * @param {ModuleProfile} profile The profile of the module
   */
  addIcon ({ kind, name, icon, displayName, tooltip, documentation }) {
    let title = (tooltip || displayName || name)
    title = title.replace(/^\w/, c => c.toUpperCase())
    this.icons[name] = yo`
      <div
        class="${css.icon} m-2"
        onclick="${() => { this.toggle(name) }}"
        onkeydown="${(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.toggle(name) } }}"
        plugin="${name}"
        title="${title}"
        role="button"
        tabindex="0"
        aria-label="${title}"
        oncontextmenu="${(e) => this.itemContextMenu(e, name, documentation)}"
        data-id="verticalIconsKind${name}"
        id="verticalIconsKind${name}"
      >
        <img class="image" src="${icon}" alt="" aria-hidden="true" />
      </div>`
    if (isBuiltinPanel(name)) {
      bindAttribute(this.icons[name], 'title', title)
      bindAttribute(this.icons[name], 'aria-label', title)
    }
    this.iconKind[kind || 'none'].appendChild(this.icons[name])
  }

  /**
   * resolve a classes list for @arg key
   * @param {Object} key
   * @param {Object} type
   */
  resolveClasses (key, type) {
    let classes = css.status
    switch (key) {
      case 'succeed':
        classes += ' fas fa-check-circle text-' + type + ' ' + css.statusCheck
        break
      case 'edited':
        classes += ' fas fa-sync text-' + type + ' ' + css.statusCheck
        break
      case 'loading':
        classes += ' fas fa-spinner text-' + type + ' ' + css.statusCheck
        break
      case 'failed':
        classes += ' fas fa-exclamation-triangle text-' + type + ' ' + css.statusCheck
        break
      default: {
        classes += ' badge badge-pill badge-' + type
      }
    }
    return classes
  }

  /**
   * Set a new status for the @arg name
   * @param {String} name
   * @param {Object} status
   */
  setIconStatus (name, status) {
    const el = this.icons[name]
    if (!el) return
    const statusEl = el.querySelector('i')
    if (statusEl) {
      el.removeChild(statusEl)
    }
    el.querySelectorAll('.sr-only').forEach((srOnly) => srOnly.remove())
    if (status.key === 'none') return // remove status

    let text = ''
    let key = ''
    if (typeof status.key === 'number') {
      key = status.key.toString()
      text = key
    } else {
      key = helper.checkSpecialChars(status.key) ? '' : status.key
      // Reserved keys map to FontAwesome icons via ::before pseudo-element
      // (see resolveClasses). Writing the key as text into the <i> element
      // would render literal words like "succeed" / "edited" next to the
      // icon -- visible as garbled text when clipped by the icon container.
      // Keep text empty for those reserved keys; only string keys that
      // fall through to the default branch (e.g. badge labels) keep the
      // text content.
      const RESERVED_ICON_KEYS = ['succeed', 'edited', 'loading', 'failed']
      text = RESERVED_ICON_KEYS.includes(key) ? '' : key
    }

    let type = ''
    if (status.type === 'error') {
      type = 'danger' // to use with bootstrap
    } else type = helper.checkSpecialChars(status.type) ? '' : status.type
    const title = helper.checkSpecialChars(status.title) ? '' : status.title

    const badge = yo`<i
      title="${title}"
      class="${this.resolveClasses(key, type)}"
      aria-hidden="true"
    >
    ${text}
    </i>`
    if (isBuiltinPanel(name) && isUiMessage(status.titleMessage)) bindAttribute(badge, 'title', status.titleMessage)
    el.appendChild(badge)

    el.classList.add(`${css.icon}`)
  }

  /**
   * Remove an icon from the map
   * @param {ModuleProfile} profile The profile of the module
   */
  removeIcon ({ kind, name }) {
    if (this.icons[name]) this.iconKind[kind || 'none'].removeChild(this.icons[name])
  }

  /**
   *  Remove active for the current activated icons
   */
  removeActive () {
    // reset filters
    const images = this.view.querySelectorAll('.image')
    images.forEach(function (im) {
      im.style.setProperty('filter', 'invert(0.5)')
    })

    // remove active
    const currentActive = this.view.querySelector('.active')
    if (currentActive) {
      currentActive.classList.remove('active')
    }
  }

  /**
   *  Add active for the new activated icon
   * @param {string} name Name of profile of the module to activate
   */
  addActive (name) {
    if (name === 'home') return
    const themeType = globalRegistry.get('themeModule').api.currentTheme().quality
    const invert = themeType === 'dark' ? 1 : 0
    const brightness = themeType === 'dark' ? '150' : '0' // should be >100 for icons with color
    const nextActive = this.view.querySelector(`[plugin="${name}"]`)
    if (nextActive) {
      const image = nextActive.querySelector('.image')
      nextActive.classList.add('active')
      image.style.setProperty('filter', `invert(${invert}) grayscale(1) brightness(${brightness}%)`)
    }
  }

  /**
   * Set an icon as active
   * @param {string} name Name of profile of the module to activate
   */
  select (name) {
    this.updateActivations(name)
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('showContent', name)
    this.events.emit('showContent', name)
  }

  /**
   * Toggles the side panel for plugin
   * @param {string} name Name of profile of the module to activate
   */
  toggle (name) {
    this.updateActivations(name)
    // TODO: Only keep `this.emit` (issue#2210)
    this.emit('toggleContent', name)
    this.events.emit('toggleContent', name)
    if (name === 'globalSearch') gtag('event', 'search_entry_clicked', { from: 'activity_bar' })
    gtag('event', 'click', { event_category: 'menu_user_action', event_label: `toggle_content_${name}` })
  }

  updateActivations (name) {
    this.removeActive()
    this.addActive(name)
  }

  onThemeChanged (themeType) {
    const invert = themeType === 'dark' ? 1 : 0
    const active = this.view.querySelector('.active')
    if (active) {
      const image = active.querySelector('.image')
      image.style.setProperty('filter', `invert(${invert})`)
    }
  }

  async itemContextMenu (e, name, documentation) {
    const actions = {}
    const isActive = await this.appManager.isActive(name)
    if (isActive && await this.appManager.canDeactivatePlugin(profile, { name })) {
      actions.Deactivate = () => {
        // this.call('manager', 'deactivatePlugin', name)
        this.appManager.deactivatePlugin(name)
        if (e.target.parentElement.classList.contains('active')) {
          this.select('filePanel')
        }
      }
    }
    const links = {}
    if (documentation) {
      links.Documentation = documentation
    }
    if (Object.keys(actions).length || Object.keys(links).length) {
      VERTICALMENU_HANDLE && VERTICALMENU_HANDLE.hide(null, true)
      VERTICALMENU_HANDLE = contextMenu(e, actions, links)
    }
    e.preventDefault()
    e.stopPropagation()
  }

  aiAssistantClick () {
    this.call('aiPanel', 'hide')
  }

  render () {
    const aiAssistant = yo`<div id='aiAssistantIcons' onclick="${this.aiAssistantClick.bind(this)}" onkeydown="${(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.aiAssistantClick() } }}" class="m-2 ${css.iconAi}" data-i18n-title="AI Assistant" title="AI Assistant" role="button" tabindex="0" data-i18n-aria-label="Toggle AI Assistant" aria-label="Toggle AI Assistant" data-id="verticalIconsAiAssistantIcons">
        <img src="assets/img/aiAssistant.png" alt="" aria-hidden="true"/>
    </div>`

    this.iconKind.fileexplorer = yo`<div id='fileExplorerIcons' data-id="verticalIconsFileExplorerIcons"></div>`
    this.iconKind.compiler = yo`<div id='compileIcons'></div>`
    this.iconKind.udapp = yo`<div id='runIcons'></div>`
    this.iconKind.testing = yo`<div id='testingIcons'></div>`
    this.iconKind.analysis = yo`<div id='analysisIcons'></div>`
    this.iconKind.debugging = yo`<div id='debuggingIcons' data-id="verticalIconsDebuggingIcons"></div>`
    this.iconKind.none = yo`<div id='otherIcons'></div>`
    this.iconKind.settings = yo`<div id='settingsIcons' data-id="verticalIconsSettingsIcons"></div>`

    this.view = yo`
      <div class="h-100">
        <div class=${css.icons}>
          ${aiAssistant}
          ${this.iconKind.fileexplorer}
          ${this.iconKind.compiler}
          ${this.iconKind.udapp}
          ${this.iconKind.testing}
          ${this.iconKind.analysis}
          ${this.iconKind.debugging}
          ${this.iconKind.none}
          ${this.iconKind.settings}
        </div>
      </div>
    `
    return this.view
  }
}

const css = csjs`
  .homeIcon {
      display: block;
      width: 42px;
      height: 42px;
      margin-bottom: 20px;
      cursor: pointer;
  }
  .homeIcon svg rect {
    fill: var(--primary);
  }
  .homeIcon svg circle {
    fill: var(--primary);
  }
  .homeIcon svg path {
    fill: var(--primary);
  }
  .homeIcon svg polygon {
    fill: var(--primary);
  }
  .icons {
  }
  .icon,.iconAi {
    cursor: pointer;
    margin-bottom: 12px;
    width: 36px;
    height: 36px;
    padding: 3px;
    position: relative;
    border-radius: 8px;
  }
  .iconAi img{
    width: 93%;
    height: 93%;
  }  
  .icon img {
    width: 28px;
    height: 28px;
    padding: 4px;
    filter: invert(0.5);
  }
  .image {
  }
  .icon svg {
    width: 28px;
    height: 28px;
    padding: 4px;
  }
  .icon[title='Settings'] {
    position: absolute;
    bottom: 0;
  }
  .status {
    position: absolute;
    bottom: 0;
    right: 0;
  }
  .statusCheck {
    font-size: 1.2em;
  }
  .statusWithBG
    border-radius: 8px;
    background-color: var(--danger);
    color: var(--light);
    font-size: 12px;
    height: 15px;
    text-align: center;
    font-weight: bold;
    padding-left: 5px;
    padding-right: 5px;
  }
`
