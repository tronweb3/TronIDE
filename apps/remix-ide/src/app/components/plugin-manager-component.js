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

import { ViewPlugin } from '@remixproject/engine-web'
import { SecureIframePlugin as IframePlugin } from './secure-iframe-plugin'
import { SecureWebsocketPlugin } from './secure-websocket-plugin'
import { PluginManagerSettings } from './plugin-manager-settings'
import * as packageJson from '../../../../../package.json'
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { t, subscribe, uiMessage } = require('../../../../../libs/remix-ui/i18n')
const { isBuiltinPanel } = require('../../../../../libs/remix-ui/i18n/builtin-panels')
const csjs = require('csjs-inject')
const EventEmitter = require('events')
const addToolTip = require('../ui/tooltip')
const _paq = window._paq = window._paq || []

const css = csjs`
  .pluginSearch {
    display: flex;
    flex-direction: column;
    align-items: center;
    background-color: var(--light);
    padding: 10px;
    position: sticky;
    top: 0;
    z-index: 2;
    margin-bottom: 0px;
  }
  .pluginSearchInput {
    height: 38px;
  }
  .pluginSearchButton {
    font-size: 13px;
  }
  .displayName {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .displayNameText {
    min-width: 0;
    overflow-wrap: anywhere;
    padding-right: 0.5rem;
  }
  .activationButton {
    flex-shrink: 0;
  }
  .activateButton {
    background-color: #176644;
    border-color: #176644;
    color: #fff;
  }
  .activateButton:hover,
  .activateButton:focus {
    background-color: #0f5132;
    border-color: #0f5132;
    color: #fff;
  }
  .pluginIcon {
    height: 0.7rem;
    width: 0.7rem;
    filter: invert(0.5);
  }
  .description {
    font-size: 13px;
    line-height: 18px;
  }
  .descriptiontext {
    display: block;
  }
  .descriptiontext:first-letter {
    text-transform: uppercase;
  }
  .row {
    display: flex;
    flex-direction: row;
  }
  .isStuck {
    background-color: var(--primary);
    color: 
  }
  .versionWarning {
    padding: 4px;
    margin: 0 8px;
    font-weight: 700;
    font-size: 9px;
    line-height: 12px;
    text-transform: uppercase;
    cursor: default;
    border: 1px solid;
    border-radius: 2px;
  }
`

const profile = {
  name: 'pluginManager',
  displayName: 'Plugin manager',
  methods: [],
  events: [],
  icon: 'assets/img/pluginManager.webp',
  description: 'Start/stop services, modules and plugins',
  kind: 'settings',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide',
  version: packageJson.version
}

// Internal service plugins have no standalone user experience and are runtime
// dependencies of their visible module. They must not appear as deactivatable
// cards in Plugin Manager.
const INTERNAL_SERVICE_PLUGINS = new Set(['solidity-logic'])

class PluginManagerComponent extends ViewPlugin {
  constructor (appManager, engine) {
    super(profile)
    this.event = new EventEmitter()
    this.appManager = appManager
    this.views = {
      root: null,
      items: {}
    }
    this.localPlugin = null
    this.localPluginLoading = false
    this.openingLocalPlugin = false
    this.activating = new Set()
    this.filter = ''
    // Labels have live DOM bindings; an active filter must recompute its
    // membership too when the visible translated names change.
    subscribe(() => { if (this.filter) this.reRender() })
    this.appManager.event.on('activate', () => { this.reRender() })
    this.appManager.event.on('deactivate', () => { this.reRender() })
    this.engine = engine
    this.engine.event.on('onRegistration', () => { this.reRender() })
  }

  isActive (name) {
    return this.appManager.actives.includes(name)
  }

  async cleanupFailedActivation (name) {
    const plugin = this.engine.plugins[name]
    if (plugin && typeof plugin.disconnect === 'function') {
      try {
        await plugin.disconnect()
      } catch (err) {
        console.error(`Cannot cleanup plugin ${name} after failed activation: ${err.message}`)
      }
    }
  }

  async activateP (name) {
    if (this.activating.has(name)) return
    this.activating.add(name)
    try {
      this.reRender()
      await this.appManager.activatePlugin(name)
      _paq.push(['trackEvent', 'manager', 'activate', name])
    } catch (err) {
      await this.cleanupFailedActivation(name)
      console.log(`Cannot activate Plugin : ${err.message}`)
      addToolTip(uiMessage('Cannot activate Plugin: {error}', { error: err.message }))
    } finally {
      this.activating.delete(name)
      this.reRender()
    }
  }

  deactivateP (name) {
    if (INTERNAL_SERVICE_PLUGINS.has(name)) return
    this.call('manager', 'deactivatePlugin', name)
    _paq.push(['trackEvent', 'manager', 'deactivate', name])
  }

  renderItem (profile) {
    const displayName = (profile.displayName) ? profile.displayName : profile.name
    const doclink = profile.documentation ? yo`<a href="${profile.documentation}" class="px-1" data-i18n-title="link to documentation" title="link to documentation" target="_blank" rel="noopener noreferrer"><i aria-hidden="true" class="fas fa-book"></i></a>`
      : yo``

    // Check version of the plugin
    let versionWarning
    // Alpha
    if (profile.version && profile.version.match(/\b(\w*alpha\w*)\b/g)) {
      versionWarning = yo`<small data-i18n-title="Version Alpha" title="Version Alpha" class="${css.versionWarning} plugin-version">${i18nText('alpha')}</small>`
    }
    // Beta
    if (profile.version && profile.version.match(/\b(\w*beta\w*)\b/g)) {
      versionWarning = yo`<small data-i18n-title="Version Beta" title="Version Beta" class="${css.versionWarning} plugin-version">${i18nText('beta')}</small>`
    }

    const activationButton = this.isActive(profile.name)
      ? yo`
      <button
        onclick="${() => this.deactivateP(profile.name)}"
        class="btn btn-secondary btn-sm" data-id="pluginManagerComponentDeactivateButton${profile.name}"
      > ${i18nText('Deactivate')} </button>
      `
      : yo`
      <button
        disabled=${this.activating.has(profile.name)}
        onclick="${() => this.activateP(profile.name)}"
        class="btn btn-sm ${css.activateButton}" data-id="pluginManagerComponentActivateButton${profile.name}"
      > ${i18nText(this.activating.has(profile.name) ? 'Loading...' : 'Activate')} </button>`

    return yo`
      <article id="remixPluginManagerListItem_${profile.name}" class="list-group-item py-1 mb-1 plugins-list-group-item" data-i18n-title=${isBuiltinPanel(profile.name) ? displayName : undefined} title="${displayName}" >
        <div class="${css.row} justify-content-between align-items-center mb-2">
          <h6 class="${css.displayName} plugin-name">
            <div class="${css.displayNameText}">
              ${isBuiltinPanel(profile.name) ? i18nText(displayName) : displayName}
              ${doclink}
              ${versionWarning}
            </div>
            <div class="${css.activationButton}">
              ${activationButton}
            </div>
          </h6>
        </div>
        <div class="${css.description} d-flex text-body plugin-text mb-2">
          <img src="${profile.icon}" class="mr-1 mt-1 ${css.pluginIcon}" alt="" aria-hidden="true" />
          <span class="${css.descriptiontext}">${isBuiltinPanel(profile.name) ? i18nText(profile.description) : profile.description}</span>
        </div>
      </article>
    `
  }

  /***************
   * SUB-COMPONENT
   */
  /**
   * Add a local plugin to the list of plugins
   */
  async openLocalPlugin () {
    if (this.openingLocalPlugin) return
    const opener = document.activeElement
    this.openingLocalPlugin = true
    let plugin
    try {
      // The connection form is only needed on demand. Keep it off the IDE's
      // cold-start path while showing immediate feedback during the chunk load.
      if (!this.localPlugin) {
        this.localPluginLoading = true
        this.reRender()
        const { default: LocalPlugin } = await import(/* webpackChunkName: "local-plugin-form" */ './local-plugin')
        this.localPlugin = new LocalPlugin()
        this.localPluginLoading = false
        this.reRender()
      }
      // Preserve the dialog return target without stealing a newer user focus.
      if (document.activeElement === document.body && opener?.isConnected && !opener.disabled) opener.focus()
      const profile = await this.localPlugin.open(this.appManager.getAll())
      if (!profile) return
      if (this.appManager.getIds().includes(profile.name)) {
        throw new Error('This name has already been used')
      }
      plugin = profile.type === 'iframe' ? new IframePlugin(profile) : new SecureWebsocketPlugin(profile)
      this.engine.register(plugin)
      await this.appManager.activatePlugin(plugin.name)
    } catch (err) {
      if (plugin && this.engine.plugins[plugin.name] === plugin && !this.isActive(plugin.name)) {
        await this.cleanupFailedActivation(plugin.name)
        if (this.engine.plugins[plugin.name] === plugin && !this.isActive(plugin.name)) {
          // Engine.remove keeps the manager profile, and our manager's remove
          // path can activate an inactive plugin. Roll back only this failed
          // new instance so its URL can be corrected without changing its name.
          delete this.engine.plugins[plugin.name]
          delete this.engine.events[plugin.name]
          delete this.engine.eventMemory[plugin.name]
          delete this.appManager.profiles[plugin.name]
        }
      }
      // TODO : Use an alert to handle this error instead of a console.log
      console.log(`Cannot create Plugin : ${err.message}`)
      addToolTip(uiMessage('Cannot create Plugin: {error}', { error: err.message }))
    } finally {
      this.openingLocalPlugin = false
      this.localPluginLoading = false
      this.reRender()
    }
  }

  render () {
    // Filtering helpers
    const isFiltered = (profile) => {
      const name = profile.displayName || profile.name
      const names = [name, profile.name]
      if (isBuiltinPanel(profile.name)) names.push(t(name))
      return names.some(name => String(name || '').toLowerCase().includes(this.filter.trim().toLowerCase()))
    }
    const isNotRequired = (profile) => !this.appManager.isRequired(profile.name)
    const isNotDependent = (profile) => !this.appManager.isDependent(profile.name)
    const isNotHome = (profile) => profile.name !== 'home'
    const isNotInternalService = (profile) => !INTERNAL_SERVICE_PLUGINS.has(profile.name)
    const sortByName = (profileA, profileB) => {
      const nameA = ((profileA.displayName) ? profileA.displayName : profileA.name).toUpperCase()
      const nameB = ((profileB.displayName) ? profileB.displayName : profileB.name).toUpperCase()
      return (nameA < nameB) ? -1 : (nameA > nameB) ? 1 : 0
    }

    // Filter all active and inactive modules that are not required
    const { actives, inactives } = this.appManager.getAll()
      .filter(isFiltered)
      .filter(isNotRequired)
      .filter(isNotDependent)
      .filter(isNotHome)
      .filter(isNotInternalService)
      .sort(sortByName)
      .reduce(({ actives, inactives }, profile) => {
        return this.isActive(profile.name)
          ? { actives: [...actives, profile], inactives }
          : { inactives: [...inactives, profile], actives }
      }, { actives: [], inactives: [] })

    const activeTile = actives.length !== 0
      ? yo`
      <nav class="plugins-list-header justify-content-between navbar navbar-expand-lg bg-light navbar-light align-items-center">
        <span class="navbar-brand plugins-list-title">${i18nText('Active Modules')}</span>
        <span class="badge badge-primary" data-id="pluginManagerComponentActiveTilesCount">${actives.length}</span>
      </nav>`
      : ''
    const inactiveTile = inactives.length !== 0
      ? yo`
      <nav class="plugins-list-header justify-content-between navbar navbar-expand-lg bg-light navbar-light align-items-center">
        <span class="navbar-brand plugins-list-title h6 mb-0 mr-2">${i18nText('Inactive Modules')}</span>
        <span class="badge badge-primary" style = "cursor: default;" data-id="pluginManagerComponentInactiveTilesCount">${inactives.length}</span>
      </nav>`
      : ''

    const settings = new PluginManagerSettings().render()

    const rootView = yo`
      <div id='pluginManager' data-id="pluginManagerComponentPluginManager">
        <header class="form-group ${css.pluginSearch} plugins-header py-3 px-4 border-bottom" data-id="pluginManagerComponentPluginManagerHeader">
          <input value=${this.filter} oninput="${e => this.filterPlugins(e)}" class="${css.pluginSearchInput} form-control" data-i18n-placeholder="Search" placeholder="Search" data-id="pluginManagerComponentSearchInput">
          <button disabled=${this.localPluginLoading} onclick="${_ => this.openLocalPlugin()}" class="${css.pluginSearchButton} btn bg-transparent text-dark border-0 mt-2 text-underline" data-id="pluginManagerComponentPluginSearchButton"> ${i18nText(this.localPluginLoading ? 'Loading...' : 'Connect to a Local Plugin')} </button>
        </header>
        <section data-id="pluginManagerComponentPluginManagerSection">
          ${!actives.length && !inactives.length && this.filter ? yo`<div class="p-3" data-id="pluginSearchEmpty" role="status">
            <p>${i18nText('No matching plugins.')}</p>
            <button type="button" class="btn btn-sm btn-secondary" data-id="pluginSearchClear" onclick=${() => {
              this.filter = ''
              this.reRender()
              this.views.root.querySelector('[data-id="pluginManagerComponentSearchInput"]').focus()
            }}>${i18nText('Clear search')}</button>
          </div>` : ''}
          ${activeTile}
          <div class="list-group list-group-flush plugins-list-group" data-id="pluginManagerComponentActiveTile">
            ${actives.map(profile => this.renderItem(profile))}
          </div>
          ${inactiveTile}
          <div class="list-group list-group-flush plugins-list-group" data-id="pluginManagerComponentInactiveTile">
            ${inactives.map(profile => this.renderItem(profile))}
          </div>
        </section>
        ${settings}
      </div>
    `
    if (!this.views.root) this.views.root = rootView
    return rootView
  }

  reRender () {
    if (this.views.root) {
      yo.update(this.views.root, this.render())
    }
  }

  filterPlugins ({ target }) {
    this.filter = target.value
    this.reRender()
  }
}

module.exports = PluginManagerComponent
