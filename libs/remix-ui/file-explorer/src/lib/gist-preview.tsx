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

import React from 'react'
import { I18nText } from '../../../i18n/react'
import QueryParams from '../../../../../apps/remix-ide/src/lib/query-params'
const { gistExclusionReason, encodeGistPath } = require('../../../../../apps/remix-ide/src/lib/gist-publish-policy')

const GIST_EMPTY_FILE_PLACEHOLDER =
  '// this line is added to create a gist. Empty file is not allowed.'

export type GistPayload = {
  description: string
  public: true
  files: Record<string, { content: string } | null>
}

const TRONIDE_CANONICAL_URL = 'https://tronide.io/'

export function gistDescription () {
  const settings = new QueryParams().get()
  const encodeSetting = value => encodeURIComponent(String(value ?? ''))
  const loaderUrl =
    `${TRONIDE_CANONICAL_URL}#version=${encodeSetting(settings.version)}` +
    `&optimize=${encodeSetting(settings.optimize)}` +
    `&runs=${encodeSetting(settings.runs)}&gist=`

  return (
    'Created with TronIDE, the real-time TRON smart contract compiler and runtime.\n' +
    `Load this gist in TronIDE at ${loaderUrl} (append this gist's URL or ID).`
  )
}

export function gistPayloadConfirmation (
  payload: GistPayload,
  requestBody: string,
  target: string,
  action: 'create' | 'update',
  excluded: string[] = []
) {
  const serializedPayload = JSON.stringify(payload, null, 2)
  const payloadBytes = new Blob([requestBody]).size
  const placeholderFiles = Object.keys(payload.files).filter(
    fileName => payload.files[fileName]?.content === GIST_EMPTY_FILE_PLACEHOLDER
  )
  const changedFiles = Object.values(payload.files).filter(Boolean).length
  const deletedFiles = Object.values(payload.files).filter(value => value === null).length

  return (
    <div data-id="gistPayloadConfirmation">
      <p>
        {action === 'create' ? <I18nText message={'Create'} /> : <I18nText message={'Update'} />} {target} <I18nText message={'using your connected GitHub account?'} /></p>
      <dl className="row mb-2">
        <dt className="col-4"><I18nText message={'Visibility'} /></dt>
        <dd className="col-8" data-id="gistPayloadVisibility">
          <strong><I18nText message={'Public'} /></strong> <I18nText message={'— anyone can view it and it may be discoverable'} /></dd>
        <dt className="col-4"><I18nText message={'Files'} /></dt>
        <dd className="col-8" data-id="gistPayloadFileCount">
          {changedFiles} <I18nText message={'included'} />{deletedFiles ? <I18nText message={', {value0} deleted'} values={{ value0: deletedFiles }} /> : ''}
        </dd>
        <dt className="col-4"><I18nText message={'Request size'} /></dt>
        <dd className="col-8" data-id="gistPayloadSize">
          {payloadBytes.toLocaleString()} <I18nText message={'bytes'} /></dd>
      </dl>
      {excluded.length > 0 && <div className="alert alert-info py-2" data-id="gistExcludedFiles">
        <I18nText message={'Excluded from public gist (metadata, credentials, generated or binary files):'} /> {excluded.join(', ')}
      </div>}
      {placeholderFiles.length > 0 && (
        <div className="alert alert-warning py-2" data-id="gistPlaceholderDisclosure">
          <strong><I18nText message={'Empty-file substitution:'} /></strong> {placeholderFiles.join(', ')} <I18nText message={'will be published with this exact placeholder because GitHub Gist does not accept empty files:'} /><code className="d-block mt-1 text-break">{GIST_EMPTY_FILE_PLACEHOLDER}</code>
        </div>
      )}
      <details open>
        <summary><I18nText message={'Review exact GitHub API payload'} /></summary>
        <pre
          className="border rounded p-2 mt-2 text-left"
          data-id="gistExactPayload"
          style={{ maxHeight: '16rem', overflow: 'auto', whiteSpace: 'pre-wrap' }}
        >
          {serializedPayload}
        </pre>
      </details>
    </div>
  )
}

export async function packageFiles (filesProvider, directory, callback, excluded: string[] = [], snapshotContent = (_path, saved) => saved) {
  const isFile = filesProvider.isFile(directory)
  const ret = Object.create(null)

  if (isFile) {
    try {
      const content = await new Promise<string>((resolve, reject) => {
        try {
          filesProvider.get(directory, (error, value) => {
            if (error) {
              return reject(new Error(
                'An error ocurred while getting file content. ' + directory
              ))
            }
            if (value === null || value === undefined) {
              return reject(new Error('File content is unavailable. ' + directory))
            }
            resolve(snapshotContent(directory, value))
          })
        } catch (error) {
          reject(error)
        }
      })
      if (gistExclusionReason(directory, content)) throw new Error('This file cannot be published: ' + gistExclusionReason(directory, content))
      const normalizedContent = /^\s+$/.test(content) || !content.length
        ? GIST_EMPTY_FILE_PLACEHOLDER
        : content
      const gistPath = encodeGistPath(directory)
      ret[gistPath] = { content: normalizedContent }
      callback(null, ret)
    } catch (e) {
      return callback(e)
    }
  } else {
    try {
      await filesProvider.copyFolderToJson(directory, ({ path, content }) => {
        content = snapshotContent(path, content)
        if (path.indexOf('gist-') === 0) {
          path = path.split('/')
          path.shift()
          path = path.join('/')
        }
        // Don't pack the resolved dependency cache (.deps/npm/...) into the gist.
        // On reload those files are written back into the workspace and, because
        // the import resolver prefers an existing local file over a fresh fetch,
        // a stale cached file (e.g. utils/Arrays.sol) shadows the version a newer
        // contract expects -> "Declaration ... not found" version-skew. Deps are
        // always re-resolved on compile, so they don't belong in the gist.
        if (gistExclusionReason(path, content)) { excluded.push(path); return }
        if (/^\s+$/.test(content) || !content.length) {
          content = GIST_EMPTY_FILE_PLACEHOLDER
        }
        path = encodeGistPath(path)
        ret[path] = { content }
      })
      callback(null, ret)
    } catch (e) {
      return callback(e)
    }
  }
}
