/*
 * Original work Copyright © 2018-2021 Remix Team
 * Licensed under the MIT License.
 *
 * Modifications Copyright © 2022 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

var yo = require('../../../../../libs/remix-ui/i18n/dom').html
var csjs = require('csjs-inject')
var EventManager = require('../../lib/events')

module.exports = class Card {
  constructor (api, events, opts) {
    const self = this
    self._api = api
    self._events = events
    self._opts = opts
    self._view = {}
    self.event = new EventManager()
  }

  render () {
    const self = this
    if (self._view.el) return self._view.el

    self._view.cardBody = yo`<div id="recorderCardBody" hidden></div>`
    self._view.arrow = yo`<i class="${css.arrow} fas fa-angle-down" aria-hidden="true"></i>`

    self._view.expandCollapseButton = yo`
    <button class="${css.toggle}" type="button" data-id="recorderCardToggle" aria-expanded="false" aria-controls="recorderCardBody" data-i18n-title="Expand or collapse" title="Expand or collapse" aria-labelledby="recorderCardTitle" onclick=${() => trigger(self._view.arrow)}>${self._view.arrow}</button>`

    self._view.statusBar = yo`<div>${self._opts.collapsedView}</div>`
    self._view.cardHeader = yo`
    <div class="d-flex justify-content-between align-items-center" onclick=${(event) => {
      if (event.target && event.target.closest && event.target.closest('button')) return
      trigger(self._view.arrow)
    }}>
      <div class="pr-1 d-flex flex-row">
        <div id="recorderCardTitle">${self._opts.title}</div>
        ${self._view.statusBar}
      </div>
      <div>${self._view.expandCollapseButton}</div>
    </div>`

    function trigger (el) {
      var body = self._view.cardBody
      var status = self._view.statusBar
      if (!el.classList) return
      el.classList.toggle('fa-angle-up')
      var arrow = el.classList.toggle('fa-angle-down') ? 'up' : 'down'
      self._view.expandCollapseButton.setAttribute('aria-expanded', arrow === 'down' ? 'true' : 'false')
      body.hidden = arrow !== 'down'
      self.event.trigger('expandCollapseCard', [arrow, body, status])
    }

    // HTML
    self._view.el = yo`
      <div class="${css.cardContainer} list-group-item border-0" data-id="recorderCard">
        ${self._view.cardHeader}
        ${self._view.cardBody}
      </div>`

    return self._view.el
  }
}

const css = csjs`
  .cardContainer {
    padding             : 0 24px 16px;
    margin              : 0;
    background          : none;
  }
  .arrow {
    font-weight         : bold;
    font-size           : 14px;
  }
  .toggle {
    display             : inline-flex;
    align-items         : center;
    justify-content     : center;
    width               : 28px;
    height              : 28px;
    margin              : 8px 0;
    padding             : 0;
    border              : 0;
    border-radius       : 4px;
    background          : transparent;
    color               : inherit;
    cursor              : pointer;
  }
  .toggle:hover {
    background          : color-mix(in srgb, currentColor 10%, transparent);
  }
  .toggle:focus-visible {
    outline             : 2px solid var(--info);
    outline-offset      : 2px;
  }

`
