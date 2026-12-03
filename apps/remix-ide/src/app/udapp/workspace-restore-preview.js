/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiErrorMessage } = require('../../../../../libs/remix-ui/i18n/messages')
const { html: yo, i18nText } = require('../../../../../libs/remix-ui/i18n/dom')
const modalDialog = require('../ui/modaldialog')
const { t, getLocale } = require('../../../../../libs/remix-ui/i18n/runtime')
function confirmWorkspaceRestore (preview, workspace) {
  const files = preview.files || []
  const added = files.filter(file => !file.conflict).length
  const body = yo`<div data-id="encryptedRestorePreview">
    ${preview.manifest?.workspaceName ? yo`<div>${i18nText('Source workspace: {workspace}', { workspace: preview.manifest.workspaceName })}</div>` : null}
    <div>${i18nText('Restore into workspace: {workspace}', { workspace })}</div>
    <div class="mt-2">${i18nText('Add {added} file(s); skip {skipped} existing file(s). Existing files will not change.', { added, skipped: files.length - added })}</div>
    ${added ? null : yo`<div class="mt-2">${i18nText('Nothing to restore: all files already exist.')}</div>`}
    <details class="mt-2"><summary>${i18nText('Files')}</summary><ul class="pl-3" style="max-height:240px;overflow:auto">${files.map(file => yo`<li>${i18nText(file.conflict ? 'Skip' : 'Add')}: ${file.targetPath}</li>`)}</ul></details>
  </div>`
  return new Promise(resolve => modalDialog('Restore backup', body,
    { label: added ? 'Restore' : 'Close', fn: () => resolve(added > 0) },
    { label: added ? 'Cancel' : '', fn: () => resolve(false) }))
}
// Only multi-entry backups need this extra step. A single-entry backup keeps
// the existing preview/confirm flow, and no entry is chosen implicitly.
function backupLabel (entry, index) {
  const name = typeof entry.id === 'string' && !/^(?:workspace-[a-f0-9]{64}|sync-[a-f0-9]+)$/i.test(entry.id) ? entry.id.slice(0, 120) : t('Backup {number}', { number: index + 1 })
  const date = new Date(entry.createdAt ?? entry.envelope?.createdAt ?? NaN)
  const size = entry.envelope?.plaintextBytes
  return [name, Number.isFinite(date.getTime()) ? date.toLocaleString(getLocale()) : t('Unknown time'), Number.isSafeInteger(size) && size >= 0 ? `${Math.ceil(size / 1024)} KB` : ''].filter(Boolean).join(' · ')
}
function selectEncryptedRestoreEntry (entries) {
  const select = yo`<select class="form-control" data-id="encryptedRestoreEntry" id="encryptedRestoreEntry" required>
    <option value="">${i18nText('Choose a workspace backup')}</option>
    ${entries.map((entry, index) => yo`<option value="${index}">${backupLabel(entry, index)}</option>`)}
  </select>`
  const body = yo`<div><label for="encryptedRestoreEntry">${i18nText('Workspace backup')}</label>${select}<div class="small text-muted mt-2">${i18nText('Backup contents are encrypted. Stored workspace IDs are name fingerprints and can reveal a guessed workspace name.')}</div></div>`
  return new Promise(resolve => {
    const dialog = modalDialog('Choose a workspace backup', body,
      {
        label: 'Continue',
        keepOpen: true,
        fn: () => {
          if (!select.reportValidity()) return
          const entry = entries[Number(select.value)]
          if (!entry) return
          dialog.hide()
          resolve(entry)
        }
      },
      { label: 'Cancel', fn: () => resolve(null) })
  })
}
function requestRecoveryPassphrase (validate) {
  const input = yo`<input type="password" class="form-control" data-id="encryptedRestorePassphrase" id="encryptedRestorePassphrase" autocomplete="off" minlength="12" required>`
  const error = yo`<div class="text-danger small mt-2" data-id="encryptedRestoreError" role="alert"></div>`
  const body = yo`<div><label for="encryptedRestorePassphrase">${i18nText('Recovery passphrase')}</label>${input}<div class="small text-muted mt-2">${i18nText('The backup supplies its recovery salt. Your passphrase is used only for this restore and is not saved.')}</div>${error}</div>`
  return new Promise(resolve => {
    let pending = false; let cancelled = false
    const dialog = modalDialog('Restore backup', body,
      {
        label: 'Continue',
        keepOpen: true,
        fn: async () => {
          if (pending || !input.reportValidity()) return
          pending = true
          const submit = dialog.container.querySelector('#modal-footer-ok')
          submit.disabled = input.disabled = true
          let phrase = input.value
          error.replaceChildren(i18nText('Unlocking…'))
          try {
            if (validate) await validate(phrase)
            if (cancelled) return
            input.value = ''
            dialog.hide()
            resolve(validate ? true : phrase)
          } catch (failure) {
            if (!cancelled) {
              input.value = ''
              error.replaceChildren(i18nText(uiErrorMessage(failure)))
            }
          } finally {
            phrase = ''
            pending = false
            submit.disabled = input.disabled = false
            if (!cancelled && input.isConnected) input.focus()
          }
        }
      },
      { label: 'Cancel', fn: () => { cancelled = true; input.value = ''; resolve(null) } })
  })
}
module.exports = { confirmWorkspaceRestore, selectEncryptedRestoreEntry, requestRecoveryPassphrase }
