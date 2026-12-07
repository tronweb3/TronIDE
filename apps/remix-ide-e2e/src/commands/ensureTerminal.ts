/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { NightwatchBrowser } from 'nightwatch'
import EventEmitter from 'events'

/** Open the terminal through its public toggle without closing an open panel. */
class EnsureTerminal extends EventEmitter {
  command (this: NightwatchBrowser): NightwatchBrowser {
    this.api
      .execute(function () {
        const input = document.querySelector('#terminalCliInput') as HTMLElement | null
        return Boolean(input && input.getClientRects().length && input.getBoundingClientRect().height)
      }, [], (result) => {
        if (!result.value) {
          this.api.waitForElementVisible('[data-id="headerToggleBottomPanel"]')
            .click('[data-id="headerToggleBottomPanel"]')
        }
      })
      .waitForElementVisible('#terminalCliInput', 10000)
      .perform(() => this.emit('complete'))
    return this
  }
}

module.exports = EnsureTerminal
