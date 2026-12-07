/* Copyright 2026 [TronIDE]. Licensed under the Apache License, Version 2.0. */
// Persist stable IDs separately from model text; translate only owned UI at
// render time, including historical responses after a locale change.
const messages = Object.freeze({
  tokenLimit: 'The response reached the output limit and may be incomplete. Review the partial answer before continuing; no actions were retried automatically.',
  toolTurnLimit: 'The task reached the tool-turn limit. Review the latest result before continuing; no actions were retried automatically.',
  taskNotExecuted: 'No workspace action was called; the task was not executed. [MODEL_DID_NOT_CALL_TOOL]',
  stopped: '⏹ Stopped.'
})
export const aiResponseNoticeMessage = id => Object.prototype.hasOwnProperty.call(messages, id) ? messages[id] : undefined
