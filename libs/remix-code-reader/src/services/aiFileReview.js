/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import sha256 from 'crypto-js/sha256.js'
import messages from '../../../remix-ui/i18n/messages.js'
import runtime from '../../../remix-ui/i18n/runtime.js'
import { FILE_REVIEW_TITLE, FILE_REVIEW_BODY, FILE_REVIEW_REJECTED } from './fileReviewCopy.js'
import { assertPublicAIFile } from './aiFilePrivacy.js'
const { uiError } = messages
const { uiMessage } = runtime

export async function reviewAIFile (host, binding, content, options = {}) {
  const { path, plugin, tool, controller } = binding
  const reject = () => { throw uiError(FILE_REVIEW_REJECTED) }
  const current = () => host._isMounted === true && plugin === host.props.plugin &&
    binding.revision === host._aiRequestConfigRevision && binding.stopEpoch === host._fileReviewEpoch &&
    tool === host._activeAiToolContext && (options.independentRequest || controller === host._aiAbort) && !tool?.signal?.aborted
  const expected = options.diff ? JSON.stringify([options.headText, content]) : content
  const verify = async () => {
    if (!current()) reject()
    const scope = () => plugin.call('fileManager', 'captureFileDisclosureContext', path)
    if (await scope() !== binding.context) reject()
    if (options.current && await plugin.call('fileManager', 'getCurrentFile') !== path) reject()
    let actual
    if (options.diff) {
      const head = await plugin.call('dGitProvider', 'resolveref', { ref: 'HEAD' }).catch(() => null)
      if (head !== options.headOid) reject()
      const old = options.inHead && head ? new TextDecoder().decode((await plugin.call('dGitProvider', 'readblob', { oid: head, filepath: path })).blob) : ''
      const work = options.inWork ? String((await plugin.call('fileManager', 'readFile', path)) ?? '') : ''
      actual = JSON.stringify([old, work])
    } else actual = String((await plugin.call('fileManager', 'readFile', path)) ?? '')
    if (actual !== expected || !current() || await scope() !== binding.context) reject()
  }
  await verify()
  const approved = await host._confirmToolAction({
    title: uiMessage(FILE_REVIEW_TITLE),
    body: uiMessage(FILE_REVIEW_BODY, { path }),
    approvalDigest: sha256(JSON.stringify([path, expected])).toString(),
    autoFocusButton: 'cancel',
    okText: uiMessage('Send this file'),
    cancelText: uiMessage('Reject')
  })
  if (!approved) reject()
  await verify()
  return verify
}

export async function reviewAISearchResults (host, results) {
  const files = new Map()
  const validations = []
  for (const result of results) {
    if (!files.has(result.path)) files.set(result.path, [])
    files.get(result.path).push(result.preview)
  }
  for (const [path, previews] of files) {
    const content = String((await host.props.plugin.call('fileManager', 'readFile', path)) ?? '')
    // Native search decorates clipped/trimmed windows with boundary ellipses.
    // Those decorations are not bytes from the saved file.
    if (previews.some(preview => {
      if (content.includes(preview)) return false
      const window = preview.replace(/^…|…$/g, '')
      return !window || !content.includes(window)
    })) throw uiError(FILE_REVIEW_REJECTED)
    if (assertPublicAIFile(path, content)) validations.push(await host._reviewAIFile(path, content))
  }
  for (const validate of validations) await validate()
}
