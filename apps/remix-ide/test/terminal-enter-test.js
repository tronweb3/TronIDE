/*
 * Focused regression coverage for terminal Enter event handling.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

function extractFunction (source, signature) {
  var start = source.indexOf(signature)
  if (start === -1) throw new Error(`Missing ${signature}`)

  var openingBrace = source.indexOf('{', start)
  var depth = 0
  for (var index = openingBrace; index < source.length; index++) {
    if (source[index] === '{') depth++
    if (source[index] === '}') depth--
    if (depth === 0) return source.slice(start, index + 1)
  }

  throw new Error(`Unterminated ${signature}`)
}

test('Terminal Enter consumes the key event and executes one command', function (t) {
  var source = fs.readFileSync(path.join(__dirname, '../src/app/panels/terminal.js'), 'utf8')
  var wrapScript = extractFunction(source, 'function wrapScript (script)')
  var changeHandler = extractFunction(source, 'function change (event)')
  var executedScripts = []
  var prevented = 0
  var stopped = 0
  var removedAutocomplete = 0
  var terminal = {
    _cmdIndex: 4,
    _cmdTemp: 'stale',
    _cmdHistory: [],
    _view: { input: { innerText: '2 + 2' } },
    _components: {
      autoCompletePopup: {
        handleAutoComplete: function () { return false },
        removeAutoComplete: function () { removedAutocomplete++ }
      }
    },
    commands: {
      script: function (script) { executedScripts.push(script) }
    }
  }
  var change = new Function('self', 'prepareTerminalScript', `${wrapScript}\n${changeHandler}\nreturn change`)(terminal, require('../src/lib/terminal-script').prepareTerminalScript) // eslint-disable-line no-new-func

  change({
    which: 13,
    ctrlKey: false,
    preventDefault: function () { prevented++ },
    stopPropagation: function () { stopped++ }
  })

  t.equal(prevented, 1, 'plain Enter prevents the contenteditable default')
  t.equal(stopped, 1, 'plain Enter cannot bubble into a synchronously opened modal')
  t.equal(executedScripts.length, 1, 'the terminal command still executes exactly once')
  t.ok(executedScripts[0].includes('2 + 2'), 'the entered command reaches the script runner')
  t.deepEqual(terminal._cmdHistory, ['2 + 2'], 'the command is recorded once in history')
  t.equal(terminal._view.input.innerText, '\n', 'the terminal input is cleared')
  t.equal(removedAutocomplete, 1, 'autocomplete cleanup still runs once')
  t.end()
})

test('Terminal Git commands fail explicitly instead of becoming silent no-ops', function (t) {
  var source = fs.readFileSync(path.join(__dirname, '../src/app/panels/terminal.js'), 'utf8')
  var predicateSource = extractFunction(source, 'function isTerminalGitCommand (script)')
  var isTerminalGitCommand = new Function(`return (${predicateSource})`)() // eslint-disable-line no-new-func

  t.ok(isTerminalGitCommand('git status'), 'git status is recognized as the disabled native bridge')
  t.ok(isTerminalGitCommand('  git log --oneline  '), 'surrounding whitespace does not bypass the guard')
  t.notOk(isTerminalGitCommand('github'), 'ordinary scripts beginning with git are not swallowed')
  t.ok(/Terminal Git commands are unavailable\. Use the Git panel/.test(source), 'the terminal gives users an actionable error')
  t.notOk(/this\.call\('git',\s*'execute'/.test(source), 'the discontinued native Git service is not called')
  t.end()
})

test('Terminal history captures the complete draft and restores it without moving the caret', function (t) {
  var source = fs.readFileSync(path.join(__dirname, '../src/app/panels/terminal.js'), 'utf8')
  var changeHandler = extractFunction(source, 'function change (event)')
  var prevented = 0
  var terminal = {
    _cmdIndex: -1,
    _cmdTemp: '',
    _cmdHistory: ['1 + 1', '2 + 2'],
    _view: { input: { innerText: 'draft-42' } },
    _components: { autoCompletePopup: { handleAutoComplete: function () { return false } } },
    putCursor2End: function () {},
    scroll2bottom: function () {}
  }
  var change = new Function('self', `${changeHandler}\nreturn change`)(terminal) // eslint-disable-line no-new-func
  var press = function (which) { change({ which, preventDefault: function () { prevented++ } }) }
  press(40)
  t.equal(terminal._view.input.innerText, 'draft-42', 'Down outside history leaves the draft untouched')
  press(38)
  t.equal(terminal._view.input.innerText, '1 + 1', 'Up reaches the newest command')
  press(38)
  t.equal(terminal._view.input.innerText, '2 + 2', 'Up reaches the older command')
  press(40)
  press(40)
  t.equal(terminal._view.input.innerText, 'draft-42', 'Down restores every character of the draft')
  terminal._view.input.innerText = 'x'
  press(38)
  press(40)
  t.equal(terminal._view.input.innerText, 'x', 'a single-character draft is also retained')
  t.equal(prevented, 7, 'history arrows suppress contenteditable cursor movement')
  t.end()
})

test('An empty autocomplete result does not swallow terminal history navigation', function (t) {
  var source = fs.readFileSync(path.join(__dirname, '../src/app/ui/auto-complete-popup.js'), 'utf8')
  var handler = extractFunction(source, 'handleAutoComplete (event, inputString)')
  var getKeyOf = function (item) { return Object.keys(item)[0] }
  var handle = new Function('Commands', 'yo', 'getKeyOf', `return ({ ${handler} }).handleAutoComplete`)({ allPrograms: [], allCommands: [] }, { update: function () {} }, getKeyOf) // eslint-disable-line no-new-func
  var popup = { isOpen: false, data: { _options: [] }, extraCommands: [], render: function () {}, moveUp: function () {} }
  var prevented = 0
  var event = { which: 38, preventDefault: function () { prevented++ } }
  t.equal(handle.call(popup, event, 'draft-42'), false, 'no suggestions lets Up reach history')
  t.equal(handle.call(popup, event, 'x\n'), false, 'contenteditable trailing newline does not consume the arrow')
  popup.extraCommands = [{ 'remix.help()': 'help' }]
  t.equal(handle.call(popup, { which: 65 }, 'remix.'), true, 'actual suggestions still open completion')
  t.equal(handle.call(popup, event, 'remix.'), true, 'an open suggestion list retains arrow navigation')
  t.equal(prevented, 1, 'only the open suggestion list consumes Up')
  t.end()
})
