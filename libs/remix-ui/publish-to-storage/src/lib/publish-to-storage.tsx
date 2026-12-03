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

import { I18nText } from '../../../i18n/react'
import React, { useEffect, useState } from 'react' // eslint-disable-line
import { ModalDialog } from '@remix-ui/modal-dialog' // eslint-disable-line
import { RemixUiPublishToStorageProps } from './types' // eslint-disable-line
import { publishToIPFS } from './publishToIPFS'
import { publishToSwarm } from './publishOnSwarm'

export const PublishToStorage = (props: RemixUiPublishToStorageProps) => {
  const { storage, fileProvider, fileManager, contract, resetStorage } = props
  const [state, setState] = useState({
    modal: {
      title: '',
      message: null,
      hide: true,
      okLabel: '',
      okFn: null,
      cancelLabel: '',
      cancelFn: null
    }
  })

  useEffect(() => {
    const storageService = async () => {
      if ((contract.metadata === undefined || contract.metadata.length === 0)) {
        modal('Publish To Storage', 'This contract may be abstract, may not implement an abstract parent\'s methods completely or not invoke an inherited contract\'s constructor correctly.')
      } else {
        if (storage === 'swarm') {
          try {
            const result = await publishToSwarm(contract, fileManager)

            modal(`Published ${contract.name}'s Metadata`, publishMessage(result.uploaded))
            // triggered each time there's a new verified publish (means hash correspond)
            fileProvider.addExternal('swarm/' + result.item.hash, result.item.content)
          } catch (err) {
            let parseError = err
            try {
              parseError = JSON.stringify(err)
            } catch (e) { console.warn('[publish-to-storage] failed to stringify swarm publish error', e) }
            modal('Swarm Publish Failed', publishMessageFailed(storage, parseError))
          }
        } else {
          try {
            const result = await publishToIPFS(contract, fileManager)

            modal(`Published ${contract.name}'s Metadata`, publishMessage(result.uploaded))
            // triggered each time there's a new verified publish (means hash correspond)
            fileProvider.addExternal('ipfs/' + result.item.hash, result.item.content)
          } catch (err) {
            modal('IPFS Publish Failed', publishMessageFailed(storage, err))
          }
        }
      }
    }

    if (storage) {
      storageService()
    }
  }, [storage])

  const publishMessage = (uploaded) => (
    <span> <I18nText message={'Metadata of "'} />{contract.name.toLowerCase()}<I18nText message={'" was published successfully.'} /> <br />
      <pre>
        <div>
          { uploaded.map((value, index) => <div key={index}><b>{ value.filename }</b> : <pre>{ value.output.url }</pre></div>) }
        </div>
      </pre>
    </span>
  )

  const publishMessageFailed = (storage, err) => (
    <span><I18nText message={'Failed to publish metadata file to'} /> { storage }<I18nText message={', please check the'} /> { storage } <I18nText message={'gateways is available.'} /> <br />
      {err}
    </span>
  )

  const handleHideModal = () => {
    setState(prevState => {
      return { ...prevState, modal: { ...prevState.modal, hide: true, message: null } }
    })
    resetStorage()
  }

  const modal = async (title: string, message: string | JSX.Element) => {
    await setState(prevState => {
      return {
        ...prevState,
        modal: {
          ...prevState.modal,
          hide: false,
          message,
          title
        }
      }
    })
  }

  return (
    <ModalDialog
      id='publishToStorage'
      title={ state.modal.title }
      message={ state.modal.message }
      hide={ state.modal.hide }
      okLabel='OK'
      okFn={() => {}}
      handleHide={ handleHideModal }>
      { (typeof state.modal.message !== 'string') && state.modal.message }
    </ModalDialog>
  )
}

export default PublishToStorage
