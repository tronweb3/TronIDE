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

/*
 * remixBleach
 * A small HTML sanitizer for debugger messages.
 */
import DOMPurify from 'dompurify'
import * as he from 'he'

const DEFAULT_WHITELIST = ['a', 'b', 'p', 'em', 'strong']

// These elements are never safe to opt back into through a custom allowlist.
const ALWAYS_FORBID_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'template',
  'svg',
  'math'
]
const TAG_NAME_PATTERN = /^[a-z][a-z0-9-]*$/

function normalizeTags (list) {
  if (!Array.isArray(list)) throw new TypeError('Sanitizer tag list must be an array')

  return list
    .filter(tag => typeof tag === 'string')
    .map(tag => tag.toLowerCase())
    .filter(tag => TAG_NAME_PATTERN.test(tag) && !ALWAYS_FORBID_TAGS.includes(tag))
}

const remixBleach = {
  whitelist: DEFAULT_WHITELIST.slice(),

  analyze: function (html) {
    const source = html == null ? '' : String(html)
    const parsed = new DOMParser().parseFromString(source, 'text/html')

    return Array.from(parsed.body.querySelectorAll('*')).map(element => ({
      full: element.outerHTML,
      name: element.tagName.toLowerCase(),
      attr: Array.from(element.attributes).map(attribute => ({
        name: attribute.name,
        value: attribute.value
      }))
    }))
  },

  sanitize: function (html, options) {
    const source = html == null ? '' : String(html)
    const settings = options || {}
    const mode = settings.mode || 'white'

    if (mode !== 'white' && mode !== 'black') {
      throw new Error('Unknown sanitization mode "' + mode + '"')
    }

    const list = normalizeTags(settings.list || remixBleach.whitelist)
    const config = {
      // Debugger messages need only basic links and emphasis. In particular,
      // never preserve event handlers, style, data, or arbitrary URL attributes.
      ALLOWED_ATTR: ['href'],
      ALLOW_DATA_ATTR: false,
      FORBID_TAGS: ALWAYS_FORBID_TAGS
    }

    if (mode === 'white') {
      config.ALLOWED_TAGS = list
    } else {
      config.FORBID_TAGS = ALWAYS_FORBID_TAGS.concat(list)
    }

    const sanitized = DOMPurify.sanitize(source, config)
    return settings.encode_entities ? he.encode(sanitized) : sanitized
  }
}

module.exports = remixBleach
