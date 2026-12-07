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
import { EventEmitter } from 'events'
import QueryParams from '../../lib/query-params'
import { decodeUrlParameter } from '../../lib/url-param-security'
import * as packageJson from '../../../../../package.json'
import yo from 'yo-yo'
const _paq = window._paq = window._paq || []

const themes = [
  { name: 'Dark', quality: 'dark', url: 'assets/css/themes/remix-dark_tvx1s2.css' },
  { name: 'Light', quality: 'light', url: 'assets/css/themes/remix-light_powaqg.css' },
  { name: 'Midcentury', quality: 'light', url: 'assets/css/themes/remix-midcentury_hrzph3.css' },
  { name: 'Black', quality: 'dark', url: 'assets/css/themes/remix-black_undtds.css' },

  { name: 'Cerulean', quality: 'light', url: 'assets/css/themes/bootstrap-cerulean.min.css' },
  { name: 'Flatly', quality: 'light', url: 'assets/css/themes/bootstrap-flatly.min.css' },
  { name: 'Spacelab', quality: 'light', url: 'assets/css/themes/bootstrap-spacelab.min.css' },
  { name: 'Cyborg', quality: 'dark', url: 'assets/css/themes/bootstrap-cyborg.min.css' }
]

const profile = {
  name: 'theme',
  events: ['themeChanged'],
  methods: ['switchTheme', 'getThemes', 'currentTheme'],
  version: packageJson.version,
  kind: 'theme'
}

export class ThemeModule extends Plugin {
  constructor (registry) {
    super(profile)
    this.events = new EventEmitter()
    this._deps = {
      config: registry.get('config').api
    }
    this.themes = Object.fromEntries(themes.map(theme => [theme.name, { ...theme, url: new URL(theme.url, document.baseURI).href }]))
    let queryTheme = decodeUrlParameter((new QueryParams()).get().theme, 128)
    queryTheme = this.themes[queryTheme] ? queryTheme : null
    let currentTheme = this._deps.config.get('settings/theme')
    currentTheme = this.themes[currentTheme] ? currentTheme : null
    this.active = queryTheme || currentTheme || 'Dark'
    this.forced = !!queryTheme
  }

  /** Return the active theme */
  currentTheme () {
    return this.themes[this.active]
  }

  /** Returns all themes as an array */
  getThemes () {
    return Object.keys(this.themes).map(key => this.themes[key])
  }

  /**
   * Init the theme
   */
  initTheme (callback) {
    if (this.active) {
      const nextTheme = this.themes[this.active] // Theme
      document.documentElement.style.setProperty('--theme', nextTheme.quality)
      const theme = yo`<link rel="stylesheet" href="${nextTheme.url}" id="theme-link"/>`
      theme.addEventListener('load', () => {
        if (callback) callback()
      })
      document.head.insertBefore(theme, document.head.firstChild)
    }
  }

  /**
   * Change the current theme
   * @param {string} [themeName] - The name of the theme
   */
  switchTheme (themeName) {
    if (themeName && !Object.keys(this.themes).includes(themeName)) {
      throw new Error(`Theme ${themeName} doesn't exist`)
    }
    const next = themeName || this.active // Name
    _paq.push(['trackEvent', 'themeModule', 'switchTo', next])
    const nextTheme = this.themes[next] // Theme
    const previous = this._appliedTheme || this.active
    this._appliedTheme = previous
    this.active = next
    const notify = theme => {
      document.documentElement.style.setProperty('--theme', theme.quality)
      this.emit('themeChanged', theme)
      this.events.emit('themeChanged', theme)
    }
    this._applyThemeStylesheet(nextTheme, () => {
      this._appliedTheme = next
      if (!this.forced) this._deps.config.set('settings/theme', next)
      notify(nextTheme)
    }, () => {
      this.active = this._appliedTheme || previous
      notify(this.themes[this.active])
      require('../ui/tooltip')(require('../../../../../libs/remix-ui/i18n/runtime').uiMessage('Theme could not be loaded. The previous theme was kept; try again.'))
    })
  }

  // Keep the working stylesheet applied until its replacement has loaded.
  // A failed or superseded request must never remove the usable theme.
  _applyThemeStylesheet (nextTheme, onApplied, onFailed) {
    if (this._pendingThemeUrl === nextTheme.url) return
    this._cancelThemeLoad?.()
    const current = document.getElementById('theme-link')
    if (!current || (current.href === nextTheme.url && current.sheet)) {
      onApplied()
      return
    }
    const candidate = document.createElement('link')
    candidate.rel = 'stylesheet'
    candidate.media = 'not all'
    candidate.href = nextTheme.url
    this._pendingThemeUrl = nextTheme.url
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      candidate.removeEventListener('load', loaded)
      candidate.removeEventListener('error', failed)
      this._pendingThemeUrl = null
      this._cancelThemeLoad = null
    }
    const cancel = () => {
      if (settled) return
      settled = true
      cleanup()
      candidate.remove()
    }
    const failed = () => { cancel(); onFailed() }
    const loaded = () => {
      if (settled) return
      settled = true
      cleanup()
      candidate.media = 'all'
      candidate.id = 'theme-link'
      current.replaceWith(candidate)
      onApplied()
    }
    const timer = setTimeout(failed, 15000)
    this._cancelThemeLoad = cancel
    candidate.addEventListener('load', loaded)
    candidate.addEventListener('error', failed)
    document.head.appendChild(candidate)
  }

  /**
   * fixes the invertion for images since this should be adjusted when we switch between dark/light qualified themes
   * @param {element} [image] - the dom element which invert should be fixed to increase visibility
   */
  fixInvert (image) {
    const invert = this.currentTheme().quality === 'dark' ? 1 : 0
    if (image) {
      image.style.filter = `invert(${invert})`
    }
  }
}
