/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { assertPublicAIFile, captureAIFileReview } from './aiFilePrivacy.js'
import messages from '../../../remix-ui/i18n/messages.js'
import { AI_SOURCE_WITHHELD as WITHHELD } from './fileReviewCopy.js'
// Bind before execution, capture the actual consumed bytes at completion, then
// review all sources before releasing any diagnostic (including other imports).
export async function captureAISourceDisclosure (host, path, requireTarget = false) {
  assertPublicAIFile(path)
  let binding
  try { binding = await captureAIFileReview(host, path) } catch (_) { throw messages.uiError(WITHHELD) }
  let snapshot
  const current = async () => {
    let scope
    try { scope = await binding.plugin.call('fileManager', 'captureFileDisclosureContext', path) } catch (_) { throw messages.uiError(WITHHELD) }
    if (!host._isMounted || binding.plugin !== host.props.plugin || binding.revision !== host._aiRequestConfigRevision || binding.stopEpoch !== host._fileReviewEpoch || binding.tool !== host._activeAiToolContext || binding.controller !== host._aiAbort || binding.tool?.signal?.aborted || scope !== binding.context) throw messages.uiError(WITHHELD)
  }
  return {
    capture: sources => {
      snapshot = sources && typeof sources === 'object' && !Array.isArray(sources)
        ? Object.fromEntries(Object.entries(sources).map(([file, value]) => [file, { content: value?.content }])) : null
    },
    verify: async () => {
      await current()
      const normalize = file => file.replace(/^browser\//, '')
      if (!snapshot || (requireTarget && !Object.keys(snapshot).some(file => normalize(file) === normalize(path)))) throw messages.uiError(WITHHELD)
      const validations = []
      // Check every hard rejection before asking for any file's consent.
      for (const [file, value] of Object.entries(snapshot)) {
        if (typeof value.content !== 'string') throw messages.uiError(WITHHELD)
        assertPublicAIFile(file, value.content)
      }
      for (const [file, value] of Object.entries(snapshot)) {
        if (assertPublicAIFile(file, value.content)) validations.push(await host._reviewAIFile(file, value.content))
      }
      for (const validate of validations) await validate()
      await current()
    }
  }
}
