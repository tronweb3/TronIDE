/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

function prepareTerminalScript (script) {
  if (/^\s*(?:remix\.|git(?:\s|$))/.test(script)) return script
  const expression = script.trim().replace(/;$/, '')
  try {
    // Compile only: never run user code to decide whether it is an expression.
    // Statements go to the existing script runner unchanged, exactly once.
    new Function(`return (\n${expression}\n)`) // eslint-disable-line no-new, no-new-func
  } catch (error) {
    return script
  }
  return `
    try {
      const result = (\n${expression}\n);
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).then(value => {
          if (value !== undefined) console.log(value);
        }).catch(error => console.error(error && error.message || error));
      } else if (result !== undefined) {
        console.log(result);
      }
    } catch (error) {
      console.error(error && error.message || error);
    }
  `
}

module.exports = { prepareTerminalScript }
