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

import { AbstractPanel } from './panel'
import * as packageJson from '../../../../../package.json'
const { isBuiltinPanel } = require('../../../../../libs/remix-ui/i18n/builtin-panels')
const csjs = require('csjs-inject')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')

const css = csjs`
  .panel {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    flex: auto;
  }
  .swapitTitle {
    margin: 0;
    color: var(--ai-title, inherit);
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .swapitTitle i{
    padding-left: 6px;
    font-size: 14px;
  }
  .swapitHeader {
    display: flex;
    align-items: center;
    padding: 16px 24px 15px;
    justify-content: space-between;
  }
  .icons i {
    height: 80%;
    cursor: pointer;
  }
  .pluginsContainer {
    height: 100%;
    overflow-y: auto;
  }
  .titleInfo {
    padding-left: 10px;
  }
  .versionBadge {
    background-color: var(--light);
    padding: 0 7px;
    font-weight: bolder;
    margin-left: 5px;
    text-transform: lowercase;
    cursor: default;
  }
`

const sidePanel = {
  name: 'sidePanel',
  displayName: 'Side Panel',
  description: '',
  version: packageJson.version,
  methods: ['addView', 'removeView']
}

// TODO merge with vertical-icons.js
export class SidePanel extends AbstractPanel {
  constructor (appManager, verticalIcons) {
    super(sidePanel)
    this.appManager = appManager
    this.header = yo`<header></header>`
    this.localProfiles = {}
    this._headerRenderGeneration = 0
    this.renderHeader()
    this.verticalIcons = verticalIcons

    // Toggle content
    verticalIcons.events.on('toggleContent', (name) => {
      if (!this.contents[name]) return
      if (this.active === name) {
        // TODO: Only keep `this.emit` (issue#2210)
        this.emit('toggle', name)
        this.events.emit('toggle', name)
        return
      }
      this.showContent(name)
      // TODO: Only keep `this.emit` (issue#2210)
      this.emit('showing', name)
      this.events.emit('showing', name)
    })
    // Force opening
    verticalIcons.events.on('showContent', (name) => {
      if (!this.contents[name]) return
      this.showContent(name)
      // TODO: Only keep `this.emit` (issue#2210)
      this.emit('showing', name)
      this.events.emit('showing', name)
    })
  }

  focus (name) {
    this.emit('focusChanged', name)
    super.focus(name)
  }

  removeView (profile) {
    const wasActive = this.active === profile.name
    super.removeView(profile)
    this.emit('pluginDisabled', profile.name)
    this.verticalIcons.unlinkContent(profile)
    // When the plugin currently shown in the side panel is deactivated, the
    // panel would otherwise keep a stale header over an empty body (e.g.
    // deactivating Contract Verification from the home cards or plugin manager).
    // Fall back to the file explorer so the side panel stays consistent — this
    // mirrors the vertical-icons context-menu deactivate behavior.
    if (wasActive) {
      if (this.contents.filePanel) {
        this.verticalIcons.select('filePanel')
      } else {
        this.renderHeader()
      }
    }
  }

  addView (profile, view, options = {}) {
    this.localProfiles[profile.name] = profile
    super.addView(profile, view)
    this.verticalIcons.linkContent(profile, options)
  }

  /**
   * Display content and update the header
   * @param {String} name The name of the plugin to display
   */
  async showContent (name) {
    super.showContent(name)
    this.renderHeader()
    this.emit('focusChanged', name)
  }

  /** The header of the side panel */
  async renderHeader () {
    const generation = ++this._headerRenderGeneration
    const active = this.active
    let name = ' - '
    let docLink = ''
    let versionWarning
    if (active) {
      let profile
      try {
        if (typeof window !== 'undefined' && /[?&]mockGetProfileFail=1/.test(window.location.search)) {
          throw new Error('mockGetProfileFail (e2e fixture)')
        }
        profile = await this.appManager.getProfile(active)
        // A just-activated local plugin can already have its view mounted
        // while the manager profile lookup still returns no value. Use the
        // profile captured by addView instead of leaving the previous title.
        if (!profile) profile = this.localProfiles[active]
      } catch (e) {
        profile = this.localProfiles[active]
      }
      if (generation !== this._headerRenderGeneration || active !== this.active) return
      if (!profile) return
      name = profile.displayName ? profile.displayName : profile.name
      // docLink = profile.documentation ? yo`<a href="${profile.documentation}" class="${css.titleInfo}" title="link to documentation" target="_blank"><i aria-hidden="true" class="fas fa-book"></i></a>` : ''
      if (profile.version && profile.version.match(/\b(\w*alpha\w*)\b/g)) {
        versionWarning = yo`<small data-i18n-title="Version Alpha" title="Version Alpha" class="badge-light ${css.versionBadge}">${i18nText('alpha')}</small>`
      }
      // Beta
      if (profile.version && profile.version.match(/\b(\w*beta\w*)\b/g)) {
        versionWarning = yo`<small data-i18n-title="Version Beta" title="Version Beta" class="badge-light ${css.versionBadge}">${i18nText('beta')}</small>`
      }
    }

    const header = yo`
      <header class="${css.swapitHeader}">
        <h6 class="${css.swapitTitle}" data-id="sidePanelSwapitTitle">${isBuiltinPanel(active) ? i18nText(name) : name}</h6>
        ${docLink}
        ${versionWarning}
      </header>
    `
    if (generation !== this._headerRenderGeneration || active !== this.active) return
    yo.update(this.header, header)
  }

  render () {
    return yo`
      <section class="${css.panel} plugin-manager">
        ${this.header}
        <div class="${css.pluginsContainer}">
          ${this.view}
        </div>
      </section>`
  }
}
