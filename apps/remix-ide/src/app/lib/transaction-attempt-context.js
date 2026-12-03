/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
let sequence = 0

// Capture once before asynchronous encoding/signing, not when a result arrives.
function bindTransactionAttempt (callback) {
  const attemptId = `transaction-attempt-${++sequence}`
  return (message, context) => callback(message, { ...context, attemptId })
}

module.exports = { bindTransactionAttempt }
