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
import { Plugin } from '@remixproject/engine'
import Web3 from 'web3'
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const modalDialogCustom = require('../ui/modal-dialog-custom')

const profile = {
  name: 'hardhat-provider',
  displayName: 'Hardhat Provider',
  kind: 'provider',
  description: 'Hardhat provider',
  methods: ['sendAsync'],
  version: packageJson.version
}

export default class HardhatProvider extends Plugin {
  constructor (blockchain) {
    super(profile)
    this.provider = null
    this.blocked = false // used to block any call when trying to recover after a failed connection.
    this.blockchain = blockchain
  }

  onDeactivation () {
    this.provider = null
    this.blocked = false
  }

  hardhatProviderDialogBody () {
    return yo`
        <div class=""> ${i18nText('Note: To run Hardhat network node on your system, go to hardhat project folder and run command:')} <div class="border p-1">npx hardhat node</div>
        <br> ${i18nText('For more info, visit:')} <a href="https://hardhat.org/getting-started/#connecting-a-wallet-or-dapp-to-hardhat-network" target="_blank" rel="noopener noreferrer">${i18nText('Hardhat Documentation')}</a>
        <br><br> ${i18nText('Hardhat JSON-RPC Endpoint')} </div>
    `
  }

  sendAsync (data) {
    return new Promise((resolve, reject) => {
      if (this.blocked) return reject(new Error('provider unable to connect'))
      // If provider is not set, allow to open modal only when provider is trying to connect
      if (!this.provider) {
        modalDialogCustom.prompt('Hardhat node request', this.hardhatProviderDialogBody(), 'http://127.0.0.1:8545', (target) => {
          this.provider = new Web3.providers.HttpProvider(target)
          this.sendAsyncInternal(data, resolve, reject)
        }, () => {
          this.sendAsyncInternal(data, resolve, reject)
        })
      } else {
        this.sendAsyncInternal(data, resolve, reject)
      }
    })
  }

  sendAsyncInternal (data, resolve, reject) {
    if (this.provider) {
      // Check the case where current environment is VM on UI and it still sends RPC requests
      // This will be displayed on UI tooltip as 'cannot get account list: Environment Updated !!'
      if (this.blockchain.getProvider() !== 'Hardhat Provider' && data.method !== 'net_listening') return reject(new Error('Environment Updated !!'))
      this.provider[this.provider.sendAsync ? 'sendAsync' : 'send'](data, async (error, message) => {
        if (error) {
          this.blocked = true
          modalDialogCustom.alert('Hardhat Provider', `Error while connecting to the hardhat provider: ${error.message}`)
          await this.call('udapp', 'setEnvironmentMode', { context: 'vm', fork: 'london' })
          this.provider = null
          setTimeout(_ => { this.blocked = false }, 1000) // we wait 1 second for letting remix to switch to vm
          return reject(error)
        }
        resolve(message)
      })
    } else {
      const result = data.method === 'net_listening' ? 'canceled' : []
      resolve({ jsonrpc: '2.0', result: result, id: data.id })
    }
  }
}

module.exports = HardhatProvider
