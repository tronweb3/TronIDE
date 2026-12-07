/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { assertPublicAIFile, captureAIFileReview } from './aiFilePrivacy.js'
import { getCompilerDiagnosticEvidence } from './aiCompilerEvidence.cjs'
import messages from '../../../remix-ui/i18n/messages.js'
import { AI_SOURCE_WITHHELD } from './fileReviewCopy.js'

// The short completion window is not a privacy boundary: classify the whole
// editor file and bind its exact bytes before allowing any provider request.
export async function prepareAIEditorDisclosure (host, { file, content, automatic = false, diagnostic } = {}) {
  const entry = { plugin: host.props.plugin, revision: host._aiRequestConfigRevision, epoch: host._fileReviewEpoch }
  const entryCurrent = () => host._isMounted && host.props.plugin === entry.plugin && host._aiRequestConfigRevision === entry.revision && host._fileReviewEpoch === entry.epoch
  const reject = () => { throw messages.uiError(AI_SOURCE_WITHHELD) }
  const evidence = diagnostic !== undefined ? getCompilerDiagnosticEvidence(diagnostic) : null
  if (diagnostic !== undefined && !evidence) reject()
  const normalize = path => path.replace(/^browser\//, '')
  if (evidence) {
    // Error text may quote any imported file, not only the location in the row.
    for (const [path, value] of Object.entries(evidence.sources)) assertPublicAIFile(path, value.content)
    // The selected editor can be an imported error location or another tab.
    // Bind the compiled root, not whichever file happens to be selected now.
    file = evidence.target
    const root = Object.entries(evidence.sources).find(([path]) => normalize(path) === normalize(file))
    if (!root || (content !== undefined && content !== root[1].content)) reject()
    content = root[1].content
  }
  if (typeof file !== 'string' || !file || typeof content !== 'string') reject()
  const review = assertPublicAIFile(file, content)
  // Background typing must never open consent dialogs. Explicit inline/Explain
  // actions may ask for this one file, using the existing byte-bound review.
  if (review && automatic) reject()
  const binding = await captureAIFileReview(host, file)
  if (!entryCurrent()) reject()
  const { plugin } = binding
  const current = () => entryCurrent() && host._isMounted && plugin === host.props.plugin &&
    binding.revision === host._aiRequestConfigRevision && binding.stopEpoch === host._fileReviewEpoch
  const verify = async () => {
    if (!current() || (evidence && getCompilerDiagnosticEvidence(diagnostic) !== evidence)) reject()
    if (await plugin.call('fileManager', 'captureFileDisclosureContext', file) !== binding.context) reject()
    if (!evidence && await plugin.call('fileManager', 'getCurrentFile') !== file) reject()
    if (await plugin.call('fileManager', 'readFile', file) !== content) reject()
    if (!current() || await plugin.call('fileManager', 'captureFileDisclosureContext', file) !== binding.context) reject()
  }
  await verify()
  const reviews = []
  const sources = evidence?.sources || { [file]: { content } }
  for (const [path, value] of Object.entries(sources)) {
    if (assertPublicAIFile(path, value.content)) reviews.push(await host._reviewAIFile(path, value.content, { independentRequest: true }))
  }
  await verify()
  return async () => {
    await verify()
    for (const validate of reviews) await validate()
    await verify()
  }
}
