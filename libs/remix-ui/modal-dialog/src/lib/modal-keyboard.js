'use strict'

// Only plain dialog surfaces and single-line text inputs use the default
// action. Links, buttons, multiline editors and native controls own Enter.
function shouldSubmitOnEnter (event) {
  if (event.defaultPrevented || event.isComposing || (event.nativeEvent && event.nativeEvent.isComposing) || event.keyCode === 229) return false
  const target = event.target
  if (!target || typeof target.closest !== 'function') return false
  if (target.closest('button, a[href], textarea, select, summary, audio[controls], video[controls], form, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="combobox"], [role="listbox"]')) return false
  if (target.tagName === 'INPUT') return /^(text|search|email|url|tel|password|number)$/.test(target.type) && !target.disabled && !target.readOnly
  return true
}

// Both dialog renderers can follow the same opener. Observe its native input
// before either renderer mounts the next confirmation.
const openingKeyTimes = new WeakMap()
function lastOpeningKeyTime (doc) {
  if (!openingKeyTimes.has(doc)) {
    openingKeyTimes.set(doc, -Infinity)
    doc.addEventListener('pointerdown', () => openingKeyTimes.set(doc, -Infinity), true)
    doc.addEventListener('keydown', event => {
      if (event.keyCode === 13 || event.keyCode === 32) openingKeyTimes.set(doc, Date.now())
    }, true)
    doc.addEventListener('keyup', event => {
      // Native Space clicks happen on release, even after a long hold without repeats.
      if (event.keyCode === 32 && event.target?.closest?.('button, input[type=button], input[type=submit]')) openingKeyTimes.set(doc, Date.now())
    }, true)
  }
  return openingKeyTimes.get(doc)
}
if (typeof document !== 'undefined') lastOpeningKeyTime(document)

module.exports = { shouldSubmitOnEnter, lastOpeningKeyTime }
