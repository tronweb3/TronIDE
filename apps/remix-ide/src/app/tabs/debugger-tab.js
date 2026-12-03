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

import toaster from '../ui/tooltip'
import { DebuggerApiMixin } from '../../../../../libs/remix-ui/debugger-ui/src/lib/api/debugger-api'
import { ViewPlugin } from '@remixproject/engine-web'
import * as packageJson from '../../../../../package.json'
import React from 'react' // eslint-disable-line
import ReactDOM from 'react-dom'
import modalDialogCustom from '../ui/modal-dialog-custom'
import * as remixBleach from '../../lib/remixBleach'
import { decode } from 'he'
const css = require('./styles/debugger-tab-styles')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../../../libs/remix-ui/i18n/runtime')

const profile = {
  name: 'debugger',
  displayName: 'Debugger',
  methods: ['debug', 'getTrace'],
  events: [],
  icon: 'assets/img/debuggerLogo.webp',
  description: 'Debug transactions',
  kind: 'debugging',
  location: 'sidePanel',
  documentation: 'https://developers.tron.network/docs/tron-ide',
  version: packageJson.version
}

export class DebuggerTab extends DebuggerApiMixin(ViewPlugin) {
  constructor () {
    super(profile)
    this.el = null
    this.initDebuggerApi()
  }

  async activate () {
    // Finish loading before ViewPlugin renders and registers the debug listeners.
    // Failed chunk requests are not cached here, so normal activation can retry.
    this.DebuggerUI ||= (await import(/* webpackChunkName: "transaction-debugger-ui" */ '../../../../../libs/remix-ui/debugger-ui/src/lib/debugger-ui')).DebuggerUI
    return super.activate()
  }

  render () {
    if (this.el) return this.el

    this.el = yo`
      <div class="${css.debuggerTabView}" id="debugView">
        <div id="debugger" class="${css.debugger}"></div>
      </div>`

    this.on('fetchAndCompile', 'compiling', (settings) => {
      toaster(yo`<div><b>${i18nText('Recompiling and debugging with params')}</b><pre class="text-left">${JSON.stringify(settings, null, '\t')}</pre></div>`)
    })

    this.on('fetchAndCompile', 'compilationFailed', (data) => {
      toaster(yo`<div><b>${i18nText('Compilation failed...')}</b> ${i18nText('continuing')} <i>${i18nText('without')}</i> ${i18nText('source code debugging.')}</div>`)
    })

    this.on('fetchAndCompile', 'notFound', (contractAddress) => {
      toaster(yo`<div><b>${i18nText(uiMessage('Contract {address} not found in source code repository', { address: contractAddress }))}</b> ${i18nText('continuing')} <i>${i18nText('without')}</i> ${i18nText('source code debugging.')}</div>`)
    })

    this.on('fetchAndCompile', 'usingLocalCompilation', (contractAddress) => {
      toaster(yo`<div><b>${i18nText('Using compilation result from Solidity module')}</b></div>`)
    })

    this.on('fetchAndCompile', 'sourceVerificationNotAvailable', () => {
      toaster(yo`<div><b>${i18nText('Source verification plugin not activated or not available.')}</b> ${i18nText('continuing')} <i>${i18nText('without')}</i> ${i18nText('source code debugging.')}</div>`)
    })

    this.renderComponent()

    return this.el
  }

  showMessage (title, message) {
    try {
      // alert() inserts a text node. Decode the sanitizer's HTML serialization
      // once so ordinary error text does not display literal &amp; / &lt; entities.
      modalDialogCustom.alert(title, decode(remixBleach.sanitize(message)))
    } catch (e) {
      console.log(e)
    }
  }

  renderComponent () {
    const DebuggerUI = this.DebuggerUI
    ReactDOM.render(
      <DebuggerUI debuggerAPI={this} />
      , this.el)
  }
}
