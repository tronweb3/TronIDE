/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createRequire } = require('node:module')
const filename = require.resolve('../../../libs/remix-code-reader/src/services/credential-content.js')
const scanner = { exports: {} }
// Read the actual module, including the canonical in-memory mutation seam.
// eslint-disable-next-line no-new-func
new Function('exports', 'require', require('typescript').transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText)(scanner.exports, createRequire(filename))
const state = (text, path) => scanner.exports.hasCredentialLiteral(text, { sourcePath: path, includeBareHex: false }) ? 'block' : scanner.exports.hasAmbiguousCredentialExpression(text, { sourcePath: path }) ? 'review' : 'allow'
const wrappers = lang => [
  ['README.md', s => '```' + lang + '\n' + s + '\n```'],
  ['notes.md', s => '`' + s + '`'],
  ['generator.js', s => 'const example = `\n' + s + '\n`;'],
  ['generator.py', s => 'source = """\n' + s + '\n"""'],
  ['docs/setup.rst', s => 'Example::\n\n    ' + s.replaceAll('\n', '\n    ')],
  ['docs/indent.md', s => 'Example:\n\n    ' + s.replaceAll('\n', '\n    ')]
]
for (const [path, wrap] of wrappers('js')) {
  test('QA197220 complete independent statements remain public: ' + path, () => {
    for (const gap of ['', ' ', '\t']) for (const ref of ['(config.value)', '({value:config.value})', 'vault.get()', 'process.env.PASSWORD']) assert.equal(state(wrap('password' + gap + '=' + gap + ref + ';' + gap + 'ordinary=0'), path), 'allow')
  })
  test('QA197220 compound statements retain later credential owners: ' + path, () => {
    for (const ref of ['(config.value)', '({value:config.value})', 'vault.get()', 'process.env.PASSWORD']) {
      for (const tail of ['API_KEY="qa-synthetic-literal"', 'privateKey=process.env.KEY || "qa-synthetic-fallback"']) assert.equal(state(wrap('password=' + ref + ';' + tail), path), 'block')
      for (const tail of ['PASSWORD=QaSynthetic', 'PASSWORD=Qa%Synthetic', 'PASSWORD=Qa Synthetic', 'PASSWORD=730519', 'API_KEY=qa.marker.literal']) assert.notEqual(state(wrap('password=' + ref + ';' + tail), path), 'allow')
    }
    for (const text of ['password=(config.value);API_KEY="qa;synthetic"', 'password=(config.value);secret={privateKey:"' + 'ab'.repeat(32) + '"}']) assert.equal(state(wrap(text), path), 'block')
  })
  test('QA197220 quoted object metadata uses explicit file review: ' + path, () => {
    for (const object of ["{algorithm:'aes-256-gcm',keyLength:32}", "{\n algorithm:'aes-256-gcm',\n keyLength:32,\n}", "({algorithm:'aes-256-gcm',nested:{label:'public'}})"]) {
      for (const tail of ['', ';ordinary=0']) assert.equal(state(wrap('secret=' + object + tail), path), 'review')
    }
    assert.equal(state(wrap('secret={algorithm:"aes",password:"qa-synthetic-secret"}'), path), 'block')
    assert.equal(state(wrap('secret={algorithm:"aes",privateKey:process.env.KEY || "qa-synthetic-fallback"}'), path), 'block')
  })
  test('QA197220 parameter bindings do not exempt fake or escaped scope: ' + path, () => {
    for (const text of ['function f(s="qa-synthetic-default"){password=s;}', 'function f(s){s="qa-synthetic-reassigned";password=s;}', 'function f(s){const s="qa-synthetic-shadow";password=s;}', 'function f(s){const alias=s;password=s;}', 'function f(s){touch();password=s;}', 'function f(s){password=s;touch();}', 'function f(s){eval("s=1");password=s;}', 'function f(s){function g(){password=s;}}', 'function f(s){} password=s;', '"function f(s){password=s;}"', '// function f(s){password=s;}']) assert.notEqual(state(wrap(text), path), 'allow', text)
    for (const text of ['function f(s){password="qa-synthetic-literal";}', 'function f(s){privateKey=process.env.KEY || "qa-synthetic-fallback";}']) assert.equal(state(wrap(text), path), 'block')
  })
  test('QA197220 incomplete single-line credential literals stay protected: ' + path, () => {
    for (const quote of ['"', "'"]) {
      for (const head of ['password=', 'password=process.env.PASSWORD || ', 'password=config.password ?? ']) {
        for (const value of ['qa-synthetic-unclosed', 'Password']) {
        // A normal UI label keeps its existing direct-assignment exception;
        // a credential fallback is not a label, even if the text is identical.
          if (head === 'password=' && value === 'Password') continue
          assert.equal(state(wrap(head + quote + value), path), 'block')
        }
      }
      for (const end of ['', '\n', '\r\n']) assert.equal(state(wrap('privateKey=' + quote + 'ab'.repeat(32) + end), path), 'block')
    }
    assert.equal(state(wrap('privateKey=`' + 'ab'.repeat(32)), path), 'block')
    for (const text of ['password=""', "password='YOUR_PASSWORD'"]) assert.equal(state(wrap(text), path), 'allow')
  })
}
for (const lang of ['js', 'solidity']) {
  for (const [path, wrap] of wrappers(lang)) {
    test('QA197220 general direct parameter bindings retain exact scope ' + lang + ' ' + path, () => {
      for (const input of ['s', 'tokenInput', 'arbitrary_ref', 'v123']) {
        for (const field of ['password', 'secret', 'apiKey']) {
          const head = lang === 'js' ? `function set(${input})` : `function set(bytes32 ${input}) external`
          assert.equal(state(wrap(`${head} { ${field}=${input}; }`), path), 'allow')
          assert.notEqual(state(wrap(`${head} { ${field}=${input}; }\n${field}=${input};`), path), 'allow')
          for (const middle of [`${input}="qa-synthetic-reassigned";`, `${input}.value="qa-synthetic-mutated";`, 'touch();', `const alias=${input};`]) assert.notEqual(state(wrap(`${head} { ${middle} ${field}=${input}; }`), path), 'allow')
        }
      }
    })
  }
}
test('QA197220 file format and separated documentation regions cannot borrow parameter bindings', () => {
  for (const path of ['setup.sh', '.env', '.env.kts', 'settings.toml']) assert.notEqual(state('function f(s){secret=s;}', path), 'allow')
  assert.notEqual(state('```bash\nfunction f(s){secret=s;}\n```', 'README.md'), 'allow')
  assert.notEqual(state('Example::\n\n    function f(s) {\n\nUnrelated prose\n\n    password=s;\n    }', 'docs/setup.rst'), 'allow')
  for (const path of ['source.js', 'README.md']) assert.equal(state('privateKey="' + 'ab'.repeat(32), path), 'block')
})

for (const length of [65535, 65536, 65537]) {
  test('QA197220 indented payload binding budget at ' + length, () => {
    const head = 'Example:\n\n'; const source = 'function f(s){secret=s;}'
    const text = head + ' '.repeat(length - head.length - source.length) + source
    assert.equal(text.length, length)
    assert.equal(state(text, 'README.md'), length <= 65536 ? 'allow' : 'review')
  })
}
test('QA197220 nested and separately invoked parameter setters retain named-file review', () => {
  for (const [path, wrap] of wrappers('js')) {
    for (const text of ['function make(input="qa-synthetic-outer-default"){function accept(s){secret=s;}accept(input);}', 'function accept(s){secret=s;}accept("qa-synthetic-argument");', 'function accept(s){secret=s;}function make(){accept("qa-synthetic-argument");}']) assert.notEqual(state(wrap(text), path), 'allow')
  }
})
test('QA197220 incomplete template and triple-quote containers require file review', () => {
  for (const sourcePath of ['README.md', 'generator.js', 'generator.py']) {
    for (const text of ['password=`qa-synthetic-open', 'const source=`\npassword=config.token', 'source="""\npassword=config.token']) assert.notEqual(state(text, sourcePath), 'allow', sourcePath + text)
  }
})
test('QA197220 preserve complete interpolated source syntax without adding bare-prefix review', () => {
  for (const [path, wrap] of wrappers('python')) {
    for (const prefix of ['f', 'F', 'rf', 'fr', 'rF', 'Fr']) {
      assert.equal(state(wrap('api_key = ' + prefix + '"{a}-{b}"'), path), 'allow')
      assert.equal(state(wrap('password = ' + prefix + "'{a}-{b}'"), path), 'allow')
      assert.equal(state(wrap('api_key = ' + prefix + '"{a}" || "qa-synthetic-fallback"'), path), 'block')
    }
    for (const value of ['f"qa-synthetic-literal"', 'QaMarker"{a}"']) assert.notEqual(state(wrap('password=' + value), path), 'allow')
  }
})

// The payload budget must reject before any delegated binding parser runs,
// even when an outer caller also guards large documents. Extract the actual
// helper; the parser spy exposes forbidden work rather than duplicating it.
const ts = require('typescript')
const sourceTree = ts.createSourceFile(filename, credentialSourceForBudget(), ts.ScriptTarget.Latest, true)
function credentialSourceForBudget () { return fs.readFileSync(filename, 'utf8') }
const budgetDeclaration = sourceTree.statements.flatMap(node => ts.isVariableStatement(node) ? [...node.declarationList.declarations] : []).find(node => node.name.getText(sourceTree) === 'boundReferencesIn')
for (const length of [65535, 65536, 65537]) {
  test('QA197220 indented payload binding budget at ' + length + ' before parser delegation', () => {
    let calls = 0
    const dependencies = { dataPath: () => false, MAX_BINDING_SOURCE_CHARS: 65536, boundParameterReferences: () => { calls++; return new Set([7]) }, indentedCodeLines: () => new Set() }
    // eslint-disable-next-line no-new-func -- Actual helper bytes with a bounded parser spy.
    const check = new Function(...Object.keys(dependencies), 'return (' + budgetDeclaration.initializer.getText(sourceTree) + ')')(...Object.values(dependencies))
    const result = check(' '.repeat(length), 'README.md')
    assert.equal(calls, length > 65536 ? 0 : 1)
    assert.equal(result.size, length > 65536 ? 0 : 1)
  })
}

for (const [path, wrap] of wrappers('js')) {
  test('QA197 Nov04 embedded setter invocation keeps per-file review: ' + path, () => {
    for (const invoke of ['[V.slot]=["qa-synthetic-setter"];', '({value:V.slot}={value:"qa-synthetic-setter"});', 'for(V.slot of ["qa-synthetic-setter"]){}', 'for(V.slot in {"qa-synthetic-setter":1}){}']) {
      assert.notEqual(state(wrap('const V={set slot(s){password=s;}};' + invoke), path), 'allow')
    }
    assert.equal(state(wrap('function set(s){password=s;}'), path), 'allow')
  })
}
