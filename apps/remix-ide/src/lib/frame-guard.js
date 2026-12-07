/*
 * Copyright © 2026 TronIDE
 * Licensed under the Apache License, Version 2.0.
 */

'use strict'

function isTopLevelWindow (targetWindow) {
  if (!targetWindow) return false
  try {
    return targetWindow.self === targetWindow.top
  } catch (error) {
    return false
  }
}

module.exports = { isTopLevelWindow }
