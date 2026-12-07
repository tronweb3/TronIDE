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

/* global localStorage */
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiError, uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const modalDialog = require('../ui/modaldialog')
const pluginSecurity = loadPluginSecurity()
const { localPluginProfileHash } = require('../../lib/plugin-profile-security')
const { isNativePluginName } = require('../../lib/plugin-trust-security')

const defaultProfile = {
  methods: [],
  location: 'sidePanel',
  type: 'iframe'
}

function assertSafePluginUrl (url, transport = 'iframe') {
  // Keep the shared validator's historical second (allowlist) argument empty;
  // pass transport explicitly so a malformed array/object type cannot be
  // mistaken for a legacy allowlist and silently treated as an iframe.
  const validation = pluginSecurity.validateLocalPluginUrl(url, undefined, transport)
  if (!validation.ok) {
    const reason = (validation.errors && validation.errors[0]) || 'Plugin URL failed validation.'
    throw uiError(reason)
  }
  if (transport === 'iframe' && typeof window !== 'undefined' && window.location?.protocol === 'https:' && new URL(validation.normalizedUrl || url).protocol === 'http:') {
    throw uiError('This secure page requires an HTTPS local plugin URL. Use https://; the URL will not be changed automatically.')
  }
  return validation
}

function loadPluginSecurity () {
  try {
    const remixLib = require('@remix-project/remix-lib')
    if (remixLib.workspace && remixLib.workspace.pluginSecurity) return remixLib.workspace.pluginSecurity
  } catch (error) {
    console.debug('[localPlugin] remix-lib pluginSecurity unavailable; using local fallback', error)
  }
  return {
    validateLocalPluginUrl: function (url, remoteAllowlistOrTransport, explicitTransport) {
      const transport = typeof remoteAllowlistOrTransport === 'string' ? remoteAllowlistOrTransport : (explicitTransport || 'iframe')
      if (transport !== 'iframe' && transport !== 'ws') {
        return { ok: false, errors: ['Local plugin connection type must be iframe or ws.'], warnings: [] }
      }
      let parsed
      try {
        parsed = new URL(url)
      } catch (error) {
        return { ok: false, errors: [`Plugin URL is not a valid URL: ${url}`], warnings: [] }
      }
      const allowedProtocols = transport === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:']
      if (allowedProtocols.indexOf(parsed.protocol) < 0) {
        if (transport === 'ws') return { ok: false, errors: ['Local WebSocket plugin URL must use ws(s).'], warnings: [] }
        return { ok: false, errors: [`Plugin URL must use http(s); got "${parsed.protocol}"`], warnings: [] }
      }
      const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1')
      if (host.includes(':')) return { ok: false, errors: ['IPv6 local plugin URLs are not supported by the browser security policy. Use localhost or 127.0.0.1.'], warnings: [] }
      const isLocal = host === 'localhost' || host === '127.0.0.1'
      if (parsed.protocol === 'http:' && !isLocal) {
        return { ok: false, errors: ['HTTP local plugin URLs are only allowed for localhost.'], warnings: [] }
      }
      if (parsed.protocol === 'https:' && !isLocal) {
        return { ok: false, errors: ['Remote plugin URLs are disabled. Use localhost or 127.0.0.1.'], warnings: [] }
      }
      if ((parsed.protocol === 'ws:' || parsed.protocol === 'wss:') && !isLocal) {
        return { ok: false, errors: ['Remote WebSocket plugin URLs are disabled. Use localhost or 127.0.0.1.'], warnings: [] }
      }
      const warnings = []
      if (isLocal) warnings.push('Only connect local plugins you trust. They can interact with your workspace.')
      return { ok: true, normalizedUrl: parsed.toString(), errors: [], warnings }
    },
    summarizePluginPermissions: function (methods) {
      return (methods || []).map((method) => `${method}: custom plugin API access`)
    }
  }
}

function sanitizeStoredLocalProfile (raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    // Corrupt 'plugins/local' value — fall back to defaults instead of throwing.
    console.debug('[localPlugin] ignoring corrupt plugins/local entry', error)
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  // Trust only a known field whitelist from this localStorage-backed profile —
  // a tampered entry could otherwise inject arbitrary fields into the form.
  const allowed = ['name', 'displayName', 'description', 'documentation', 'url', 'methods', 'location', 'icon', 'type', 'version']
  const clean = {}
  for (const key of allowed) {
    if (parsed[key] !== undefined) clean[key] = parsed[key]
  }
  // methods drives the permission surface — force a string[] or drop it.
  if (clean.methods !== undefined && !(Array.isArray(clean.methods) && clean.methods.every((m) => typeof m === 'string'))) {
    clean.methods = []
  }
  return clean
}

module.exports = class LocalPlugin {
  /**
   * Open a modal to create a local plugin
   * @param {Profile[]} plugins The list of the plugins in the store
   * @returns {Promise<{api: any, profile: any}>} A promise with the new plugin profile
   */
  open (plugins) {
    this.profile = this.profile || sanitizeStoredLocalProfile(localStorage.getItem('plugins/local')) || { ...defaultProfile, methods: [] }
    const form = this.form()
    return new Promise((resolve) => {
      const onValidation = () => {
        try {
          const profile = this.create()
          dialog.hide()
          resolve(profile)
        } catch (err) {
          const error = form.querySelector('[role="alert"]')
          error.replaceChildren(i18nText(uiErrorMessage(err)))
          error.hidden = false
          form.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'))
          const field = form.querySelector(err.field || '#plugin-url')
          if (field) { field.setAttribute('aria-invalid', 'true'); field.focus() }
        }
      }
      const dialog = modalDialog('Local Plugin', form,
        { keepOpen: true, fn: onValidation },
        { fn: () => resolve() }, '#plugin-name'
      )
    })
  }

  /**
   * Create the object to add to the plugin-list
   */
  create () {
    const profile = {
      icon: 'assets/img/localPlugin.webp',
      methods: [],
      location: 'sidePanel',
      type: 'iframe',
      ...this.profile
    }
    if (!profile.location) throw new Error('Plugin should have a location')
    profile.name = (profile.name || '').trim()
    profile.url = (profile.url || '').trim()
    if (!profile.name) throw Object.assign(uiError('Enter a plugin name.'), { field: '#plugin-name' })
    if (isNativePluginName(profile.name)) throw Object.assign(uiError('Plugin name "{name}" is reserved by TronIDE.', { name: profile.name }), { field: '#plugin-name' })
    if (!profile.url) throw uiError('Enter a local plugin URL.')
    const validation = assertSafePluginUrl(profile.url, profile.type)
    profile.url = validation.normalizedUrl || profile.url
    profile.hash = localPluginProfileHash(profile)
    profile.securityWarnings = validation.warnings
    profile.permissionSummary = pluginSecurity.summarizePluginPermissions(profile.methods || [])
    localStorage.setItem('plugins/local', JSON.stringify(profile))
    return profile
  }

  updateName ({ target }) {
    this.profile.name = target.value
  }

  updateUrl ({ target }) {
    this.profile.url = target.value
  }

  updateDisplayName ({ target }) {
    this.profile.displayName = target.value
  }

  updateProfile (key, e) {
    this.profile[key] = e.target.value
  }

  updateMethods ({ target }) {
    this.profile.methods = target.value.split(',').map(method => method.trim()).filter(Boolean)
  }

  /** The form to create a local plugin */
  form () {
    const name = this.profile.name || ''
    const url = this.profile.url || ''
    const displayName = this.profile.displayName || ''
    const methods = (this.profile.methods && this.profile.methods.join(',')) || ''
    const radioSelection = (key, label, message) => {
      return this.profile[key] === label
        ? yo`<div class="radio">
          <input class="form-check-input" type="radio" name="${key}" onclick="${e => this.updateProfile(key, e)}" value="${label}" id="${label}" data-id="localPluginRadioButton${label}" checked="checked" />
          <label class="form-check-label" for="${label}">${i18nText(message)}</label>
        </div>`
        : yo`<div class="radio">
          <input class="form-check-input" type="radio" name="${key}" onclick="${e => this.updateProfile(key, e)}" value="${label}" id="${label}" data-id="localPluginRadioButton${label}" />
          <label class="form-check-label" for="${label}">${i18nText(message)}</label>
        </div>`
    }

    return yo`
    <form id="local-plugin-form" onsubmit="${event => event.preventDefault()}">
      <div id="local-plugin-error" class="alert alert-danger" role="alert" hidden></div>
      <div class="form-group">
        <label for="plugin-name">${i18nText('Plugin Name')} <small>${i18nText('(required)')}</small></label>
        <input class="form-control" oninput="${e => this.updateName(e)}" value="${name}" id="plugin-name" data-id="localPluginName" data-i18n-placeholder="Should be camelCase" placeholder="Should be camelCase">
      </div>
      <div class="form-group">
        <label for="plugin-displayname">${i18nText('Display Name')}</label>
        <input class="form-control" oninput="${e => this.updateDisplayName(e)}" value="${displayName}" id="plugin-displayname" data-id="localPluginDisplayName" data-i18n-placeholder="Name in the header" placeholder="Name in the header">
      </div>

      <div class="form-group">
        <label for="plugin-methods">${i18nText('Api (comma separated list of methods name)')}</label>
        <input class="form-control" oninput="${e => this.updateMethods(e)}" value="${methods}" id="plugin-methods" data-id="localPluginMethods" data-i18n-placeholder="Methods" placeholder="Methods">
      </div>

      <div class="form-group">
        <label for="plugin-url">${i18nText('Url')} <small>${i18nText('(required)')}</small></label>
        <input class="form-control" oninput="${e => this.updateUrl(e)}" value="${url}" id="plugin-url" data-id="localPluginUrl" data-i18n-placeholder="ex: https://localhost:8000" placeholder="ex: https://localhost:8000">
        <small class="form-text text-muted">${i18nText('Local plugins must use localhost or 127.0.0.1. Use http(s) for iframe and ws(s) for Websocket; secure TronIDE pages require secure local endpoints. Remote plugin URLs are not supported.')}</small>
      </div>
      <h6>${i18nText('Type of connection')} <small>${i18nText('(required)')}</small></h6>
      <div class="form-check form-group">
        ${radioSelection('type', 'iframe', 'Iframe')}
        ${radioSelection('type', 'ws', 'Websocket')}
      </div>
      <h6>${i18nText('Location in remix')} <small>${i18nText('(required)')}</small></h6>
      <div class="form-check form-group">
        ${radioSelection('location', 'sidePanel', 'Side Panel')}
        ${radioSelection('location', 'mainPanel', 'Main Panel')}
        ${radioSelection('location', 'none', 'None')}
      </div>
    </form>`
  }
}

module.exports.assertSafePluginUrl = assertSafePluginUrl
module.exports.profileHash = localPluginProfileHash
