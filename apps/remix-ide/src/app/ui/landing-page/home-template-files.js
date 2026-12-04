/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { workspace } from '@remix-project/remix-lib'
const { html: yo, i18nText } = require('../../../../../../libs/remix-ui/i18n/dom')
const { uiMessage } = require('../../../../../../libs/remix-ui/i18n/runtime')
const { homeActionErrorMessage } = require('../../../lib/home-notification')
const globalRegistry = require('../../../global/registry')
const modalDialog = require('../modaldialog')
const tooltip = require('../tooltip')

const tronTemplates = workspace && workspace.tronTemplates ? workspace.tronTemplates.TRON_TEMPLATES : []
const getTronTemplateFiles = (template) => {
  if (workspace?.tronTemplates?.getTronTemplateFiles) return workspace.tronTemplates.getTronTemplateFiles(template)
  return [{ path: template.path, content: template.content }]
}

async function createTemplateFile (home, template) {
  try {
    const fileManager = globalRegistry.get('filemanager').api
    const templateFiles = getTronTemplateFiles(template)
    // Bind the click before activation, filesystem reads, and a possible
    // overwrite confirmation. A branch/workspace switch while the dialog
    // is open must not redirect the accepted overwrite into the new tree.
    const mutationContexts = new Map(templateFiles.map((file) => [file.path, fileManager.captureWorkspaceMutationContext(file.path)]))
    await home.appManager.activatePlugin('filePanel')
    home.verticalIcons.select('filePanel')
    const writeAndOpen = async (verb) => {
      for (const file of templateFiles) {
        await fileManager.writeFile(file.path, file.content, mutationContexts.get(file.path))
      }
      await fileManager.open(template.path)
      tooltip(uiMessage(verb === 'created' ? '{name} created ({count} file(s)).' : '{name} overwritten ({count} file(s)).', { name: template.name, count: templateFiles.length }))
    }
    const existing = []
    const conflicts = []
    for (const file of templateFiles) {
      if (!await fileManager.exists(file.path)) continue
      existing.push(file.path)
      if (await fileManager.readFile(file.path) !== file.content) conflicts.push(file.path)
    }
    if (existing.length === templateFiles.length && conflicts.length === 0) {
      // Already present and unchanged: nothing to write. Say so honestly
      // (the old path silently re-wrote and claimed "created", which read
      // as "the click did nothing / lied").
      await fileManager.open(template.path)
      tooltip(uiMessage('{name} is unchanged. Opened {path}.', { name: template.name, path: template.path }))
      return
    }
    if (conflicts.length) {
      // Existing user-edited files are replaced only after one explicit
      // confirmation covering the complete workspace template.
      modalDialog(uiMessage('Replace {name} files?', { name: template.name }), yo`
        <div data-id="landingTemplateOverwriteBody">
          ${i18nText('These files differ from the template and will be replaced: {files}', { files: conflicts.join(', ') })}
        </div>`,
      {
        label: 'Replace',
        fn: async () => {
          try {
            await writeAndOpen('overwritten')
          } catch (error) {
            console.log(error)
            tooltip(homeActionErrorMessage(error))
          }
        }
      },
      { label: 'Cancel', fn: () => {} })
      return
    }
    await writeAndOpen('created')
  } catch (error) {
    console.log(error)
    tooltip(homeActionErrorMessage(error))
  }
}

// All TRON templates are offered, not just the first one: a small chooser
// writes the picked template into the current workspace.
export function chooseTemplateFile (home, createNewFile) {
  if (!tronTemplates.length) return createNewFile()
  const select = yo`
    <select class="form-control custom-select" data-id="landingTemplateSelect">
      ${tronTemplates.map((template) => yo`<option value="${template.id}" data-i18n-title="${template.description}" title="${template.description}">${template.name}</option>`)}
    </select>`
  modalDialog('Start from a TRON template', yo`
    <div>
      <div class="mb-2">${i18nText('The template contract is added to the current workspace.')}</div>
      ${select}
    </div>`,
  {
    label: 'Create',
    fn: () => {
      const picked = tronTemplates.find((template) => template.id === select.value) || tronTemplates[0]
      createTemplateFile(home, picked)
    }
  }, {
    label: 'Cancel',
    fn: () => {}
  })
}
