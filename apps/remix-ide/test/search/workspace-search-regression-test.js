'use strict'

const test = require('tape')
const { searchWorkspaceFiles, createWorkspaceReplacePreview, collectSearchableFiles } = require('../../src/app/search/workspace-search')

test('explicit empty exclusions include artifacts in collection, search and replace', async t => {
  const file = { path: 'artifacts/Scan.json', content: 'needle' }
  const host = { readdir: async dir => dir ? { [file.path]: file } : { artifacts: { path: 'artifacts', isDirectory: true } }, readFile: async () => file.content }
  t.equal((await collectSearchableFiles(host)).files.length, 0, 'unset exclusion retains the default')
  for (const excludePattern of ['', '   ', 'unmatched']) {
    const collected = await collectSearchableFiles(host, undefined, { excludePattern })
    t.equal(collected.files.length, 1, 'explicit no-exclusion collects artifacts')
    t.equal(searchWorkspaceFiles(collected.files, { query: 'needle', excludePattern }).totalMatches, 1)
    t.equal(createWorkspaceReplacePreview(collected.files, { query: 'needle', excludePattern }, 'updated').updates[0].content, 'updated')
  }
  t.end()
})

test('glob path and segment matching stay bounded for repeated wildcards', t => {
  const { spawnSync } = require('node:child_process')
  const filename = require.resolve('../../src/app/search/workspace-search')
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('assert'); const { matchesGlob } = require(${JSON.stringify(filename)});
    const path = Array(40).fill('d').join('/') + '/Scan.sol';
    for (const pattern of [Array(40).fill('**').join('/'), Array(20).fill('**/d').join('/')]) {
      assert.equal(matchesGlob(path, pattern + '/missing.sol'), false);
      assert.equal(matchesGlob(path, pattern + '/*.sol'), true);
    }
    assert.equal(matchesGlob('Scan.sol', '**/*.sol'), true);
    assert.equal(matchesGlob('a/Scan.sol', 'b/**'), false);
    assert.equal(matchesGlob('a'.repeat(40) + '.sol', '*a'.repeat(20) + 'b'), false);
    assert.equal(matchesGlob('a'.repeat(40) + '.sol', '*a'.repeat(20) + '*.sol'), true);
    assert.equal(matchesGlob('contracts/Scan.sol', 'contracts/S?an.*'), true);
    assert.equal(matchesGlob('contracts/Scan.sol', 'contracts/S?an.ts'), false);
    assert.equal(matchesGlob('contracts/A+B.sol', 'contracts/A+B.sol'), true);
  `], { timeout: 2000, encoding: 'utf8' })
  t.equal(result.status, 0, result.error?.message || result.stderr || 'correct results without exponential backtracking')
  t.end()
})

test('replacement never applies beyond a complete confirmed preview', (t) => {
  for (const count of [999, 1000, 1001, 1100]) {
    const files = [{ path: 'Many.js', content: Array(count).fill('needle').join('\n') }]
    const preview = createWorkspaceReplacePreview(files, { query: 'needle' }, 'new')
    t.equal(preview.canApply, count <= 1000, `${count} hits: apply only when complete`)
    t.equal(preview.truncated, count > 1000, `${count} hits: exact boundary is not truncated`)
    if (count > 1000) t.deepEqual(preview.updates, [], 'no unreviewed updates retained')
    else t.equal(preview.updates[0].content.split('new').length - 1, preview.totalMatches, 'confirmed count equals writes')
  }
  const multiple = createWorkspaceReplacePreview([{ path: 'A.js', content: 'n' }, { path: 'B.js', content: 'n' }], { query: 'n', limits: { maxFiles: 1 } }, 'x')
  t.equal(multiple.canApply, false, 'file-budget truncation also blocks writes')
  t.deepEqual(multiple.updates, [], 'file-budget partial preview holds no edits')
  t.end()
})

test('regex replacement follows the same per-line semantics as search', (t) => {
  for (const eol of ['\n', '\r\n']) {
    const files = [{ path: 'Anchor.js', content: ['FIRST', 'qa_anchor', 'qa_anchor', 'LAST'].join(eol) }]
    for (const query of ['^qa_(anchor)', 'qa_(anchor)$']) {
      const preview = createWorkspaceReplacePreview(files, { query, useRegex: true }, 'new_$1')
      t.equal(preview.totalMatches, 2, 'both non-first lines found')
      t.equal(preview.canApply, true, 'can apply matching anchored regex')
      t.equal(preview.updates[0]?.content, ['FIRST', 'new_anchor', 'new_anchor', 'LAST'].join(eol), 'capture groups and original line endings retained')
    }
    const noCrossLine = createWorkspaceReplacePreview(files, { query: 'FIRST[\\s\\S]*LAST', useRegex: true }, 'bad')
    t.equal(noCrossLine.canApply, false, 'does not replace a cross-line match absent from preview')
  }
  t.end()
})

test('literal queries retain leading, trailing and all-whitespace characters', (t) => {
  const files = [{ path: 'Space.js', content: '// qa_space\n// xqa_spacex\n// qa_space tail' }]
  const result = searchWorkspaceFiles(files, { query: ' qa_space ' })
  t.equal(result.totalMatches, 1, 'only the exact space-delimited match is found')
  t.equal(result.results[0]?.line, 3, 'only the intended line is found')
  const replacement = createWorkspaceReplacePreview(files, { query: ' qa_space ' }, ' changed ')
  t.equal(replacement.updates[0]?.content, '// qa_space\n// xqa_spacex\n// changed tail', 'no broader replacements')
  const whitespace = createWorkspaceReplacePreview([{ path: 'White.js', content: 'a  b\tc' }], { query: '  ' }, ' ')
  t.equal(whitespace.totalMatches, 1, 'pure whitespace is a valid literal query')
  t.equal(whitespace.updates[0]?.content, 'a b\tc', 'can normalize exact spaces')
  t.equal(searchWorkspaceFiles(files, { query: '' }).totalMatches, 0, 'empty string still does not search')
  t.end()
})

test('plain replacement is literal and shares whole-word match boundaries', (t) => {
  for (const replacement of ['$&', '$$', '$1', '$`', "$'"]) {
    const preview = createWorkspaceReplacePreview([{ path: 'Dollar.js', content: '// qa_dollar' }], { query: 'qa_dollar' }, replacement)
    t.equal(preview.canApply, true, 'literal ' + replacement + ' is an edit')
    t.equal(preview.updates[0]?.content, '// ' + replacement, 'literal ' + replacement + ' is not expanded')
  }
  const word = createWorkspaceReplacePreview([{ path: 'Punctuation.js', content: 'foo() xfoo() foo()x' }], { query: 'foo()', matchWholeWord: true }, 'bar()')
  t.equal(word.totalMatches, 1, 'punctuation-containing query has one whole-word match')
  t.equal(word.updates[0]?.content, 'bar() xfoo() foo()x', 'replacement uses the same boundaries as search')
  const capture = createWorkspaceReplacePreview([{ path: 'Regex.js', content: 'hello name' }], { query: 'hello (\\w+)', useRegex: true }, '$1')
  t.equal(capture.updates[0]?.content, 'name', 'regex capture replacement remains supported')
  t.end()
})

test('regex replacement previews zero-length insertions and preserves native templates', (t) => {
  const preview = createWorkspaceReplacePreview([{ path: 'Zero.js', content: 'a\nz' }], { query: 'a|$', useRegex: true }, 'x')
  t.equal(preview.totalMatches, 3, 'preview includes every insertion point and nonempty match')
  t.equal(preview.updates[0]?.content, 'xx\nzx', 'each previewed position is applied exactly once')
  const content = 'before ab after'
  for (const query of ['(a)(b)', '(?<first>a)(b)(c)?']) {
    for (const replacement of ['$&', '$$', '$1-$2-$3', '$01-$10-$99-$0', '$`', "$'", '$<first>-$<missing>']) {
      const result = createWorkspaceReplacePreview([{ path: 'Capture.js', content }], { query, useRegex: true }, replacement)
      t.equal(result.updates[0]?.content || content, content.replace(new RegExp(query, 'gi'), replacement), `native capture/template semantics: ${query} → ${replacement}`)
    }
  }
  t.end()
})

test('collection limits and unreadable files cannot yield an applicable partial preview', async (t) => {
  const host = (names, unreadable) => ({
    readdir: async () => Object.fromEntries(names.map(path => [path, { path }])),
    readFile: async (path) => { if (path === unreadable) throw new Error('Read failed'); return 'needle' }
  })
  const exact = await collectSearchableFiles(host(['A.js', 'B.js']), { maxFiles: 2 })
  t.equal(exact.truncated, false, 'exact file boundary is complete')
  const limited = await collectSearchableFiles(host(['A.js', 'B.js', 'C.js']), { maxFiles: 2 })
  t.equal(limited.truncated, true, 'additional unread file marks the collection incomplete')
  const preview = createWorkspaceReplacePreview(limited.files, { query: 'needle', truncated: limited.truncated }, 'x')
  t.equal(preview.canApply, false, 'collection truncation blocks replacement')
  t.deepEqual(preview.updates, [], 'no partial edits retained')
  const unreadable = await collectSearchableFiles(host(['A.js', 'B.js'], 'B.js'), { maxFiles: 3 })
  t.equal(unreadable.skippedFiles, 1, 'failed read reported')
  t.equal(createWorkspaceReplacePreview(unreadable.files, { query: 'needle', skippedFiles: unreadable.skippedFiles }, 'x').canApply, false, 'failed read also blocks partial replacement')
  t.end()
})

test('literal match offsets stay bound to the original Unicode text', (t) => {
  const preview = createWorkspaceReplacePreview([{ path: 'Unicode.js', content: '// İ qa_unicode' }], { query: 'qa_unicode' }, 'changed')
  t.equal(preview.totalMatches, 1, 'finds the literal query after a case-expanding character')
  t.equal(preview.results[0].column, 6, 'column counts original UTF-16 positions, not lowercased text')
  t.equal(preview.updates[0].content, '// İ changed', 'replacement does not leave a stray first character')
  const escaped = createWorkspaceReplacePreview([{ path: 'Escape.js', content: '[a+]' }], { query: '[a+]' }, 'literal')
  t.equal(escaped.updates[0].content, 'literal', 'regex metacharacters remain literal')
  t.equal(searchWorkspaceFiles([{ path: 'Unicode.js', content: 'K' }], { query: 'k' }).totalMatches, 1, 'Unicode case folding remains supported')
  t.equal(searchWorkspaceFiles([{ path: 'Unicode.js', content: '𐐀' }], { query: '𐐨' }).totalMatches, 1, 'astral-letter case folding remains supported')
  t.end()
})

test('whole-word search and replacement respect Unicode word characters', t => {
  for (const [content, query, expected] of [
    ['café caf', 'caf', 'café X'],
    ['cafe\u0301 cafe', 'cafe', 'cafe\u0301 X'],
    ['𐐀word word𐐀 word', 'word', '𐐀word word𐐀 X'],
    ['中文词 中文', '中文', '中文词 X'],
    ['alpha alphabet xalpha alpha1', 'alpha', 'X alphabet xalpha alpha1'],
    ['caf—caf', 'caf', 'X—X']
  ]) {
    const preview = createWorkspaceReplacePreview([{ path: 'Words.txt', content }], { query, matchWholeWord: true }, 'X')
    t.equal(preview.totalMatches, expected.split('X').length - 1, content)
    t.equal(preview.updates[0].content, expected, 'only complete words are replaced')
  }
  t.end()
})

test('preview highlight intersects the visible text after trimming whitespace', t => {
  for (const [line, query, highlighted] of [
    [' needle padded ', ' needle ', 'needle '],
    ['before needle ', 'needle ', 'needle'],
    ['\tneedle tail', '\tneedle', 'needle'],
    ['   tail', '  ', ''],
    ['before needle after', 'needle', 'needle']
  ]) {
    const result = searchWorkspaceFiles([{ path: 'A.sol', content: line }], { query })
    const hit = result.results[0]
    t.ok(hit, 'finds ' + JSON.stringify(query))
    t.equal(hit.preview.slice(hit.previewMatch.start, hit.previewMatch.start + hit.previewMatch.length), highlighted, 'never highlights characters outside the match')
  }
  t.end()
})

test('display groups merge matches on a line without changing individual search positions', t => {
  const result = searchWorkspaceFiles([{ path: 'A.sol', content: ' needle alpha NEEDLE\nneedle' }], 'needle')
  t.equal(result.totalMatches, 3)
  t.equal(result.results.length, 3, 'machine results retain exact individual positions')
  t.equal(result.groups[0].lines.length, 2, 'UI receives one row per line')
  t.equal(result.groups[0].lines[0].matchCount, 2)
  const line = result.groups[0].lines[0]
  t.deepEqual(line.previewMatches.map(range => line.preview.slice(range.start, range.start + range.length)), ['needle', 'NEEDLE'], 'all occurrences highlighted on the shared line')
  t.end()
})

test('default workspace search includes notes and preview shows exact replacement output', t => {
  const files = [{ path: '中文.md', content: 'DOC_ONLY\nneedle needle' }, { path: '.git/config', content: 'DOC_ONLY' }]
  const result = searchWorkspaceFiles(files, 'DOC_ONLY')
  t.equal(result.totalMatches, 1, 'notes included; hidden Git metadata excluded')
  t.equal(result.results[0].path, '中文.md')
  for (const [query, replacement, useRegex, expected] of [
    ['needle', '$&', false, '$& $&'], ['(need)le', '$1', true, 'need need'], ['needle', '', false, ' '], ['needle', 'x\ny', false, 'x\ny x\ny']
  ]) {
    const preview = createWorkspaceReplacePreview(files, { query, useRegex }, replacement)
    const diff = preview.groups[0].lines[0].replacementPreview
    t.equal(diff.before, 'needle needle')
    t.equal(diff.after, expected, 'preview reflects actual replacement including dollars, regex captures and newlines')
    t.equal(preview.updates[0].content, 'DOC_ONLY\n' + diff.after, 'diff and saved bytes agree')
  }
  t.end()
})

test('excluded generated files never consume the search collection quota', async t => {
  const reads = []; const directories = []
  const host = {
    readdir: async dir => {
      directories.push(dir)
      if (dir === '/') return { artifacts: { path: 'artifacts', isDirectory: true }, contracts: { path: 'contracts', isDirectory: true }, 'z.json': { path: 'z.json' } }
      if (dir === 'artifacts') return Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`${i}.json`, { path: `artifacts/${i}.json` }]))
      return { 'A.sol': { path: 'contracts/A.sol' } }
    },
    readFile: async path => { reads.push(path); return 'needle' }
  }
  for (const filters of [{ includePattern: 'contracts/**' }, { includePattern: 'contracts/A.sol', excludePattern: '**/*.json' }]) {
    const collected = await collectSearchableFiles(host, { maxFiles: 1 }, filters)
    t.deepEqual(collected.files.map(file => file.path), ['contracts/A.sol'])
    t.equal(collected.truncated, false, 'only matching candidates count toward the limit')
    t.equal(searchWorkspaceFiles(collected.files, { query: 'needle', ...filters }).totalMatches, 1)
  }
  t.deepEqual(reads, ['contracts/A.sol', 'contracts/A.sol'], 'excluded files are not read')
  t.equal(directories.filter(dir => dir === 'artifacts').length, 1, 'default artifacts/** filter prunes the entire directory')
  const result = searchWorkspaceFiles([{ path: 'A.sol', content: 'needle' }, { path: 'z.json', content: 'needle' }], { query: 'needle', includePattern: '*.sol', limits: { maxFiles: 1 } })
  t.equal(result.truncated, false, 'excluded files after an exact quota do not imply an incomplete search')
  t.end()
})


test('zero-width anchors and lookaheads share exact preview/apply positions', (t) => {
  for (const [content, query, count, expected] of [
    ['a\n\nb\n', '^', 4, '// a\n// \n// b\n// '],
    ['a\r\nb\r\n', '$', 3, 'a// \r\nb// \r\n// '],
    ['café 🙂', '(?=🙂)', 1, 'café // 🙂'],
    ['', '^$', 1, '// '],
    ['aba', '(?=a)', 2, '// ab// a']
  ]) {
    const result = createWorkspaceReplacePreview([{ path: 'Insert.txt', content }], { query, useRegex: true }, '// ')
    t.equal(result.totalMatches, count, query + ' counts each insertion point, including empty lines')
    t.equal(result.updates[0]?.content, expected, query + ' preserves content and line separators')
    t.ok(result.groups[0].lines.every(hit => hit.previewMatches.every(range => range.length === 0)), 'insertion previews have zero-width ranges')
    t.ok(result.groups[0].lines.every(hit => hit.replacementPreview.after.includes('// ')), 'each line shows the inserted text')
  }
  const limited = createWorkspaceReplacePreview([{ path: 'Bound.txt', content: 'aaaa' }], { query: '(?=a)', useRegex: true, limits: { maxResults: 2 } }, 'x')
  t.equal(limited.truncated, true, 'insertion points obey the result limit')
  t.equal(limited.canApply, false, 'a truncated preview cannot apply hidden insertions')
  t.end()
})


test('search and replacement use CR-only line boundaries without changing newline bytes', t => {
  const files = [{ path: 'A.sol', content: 'head\rneedle\rneedle\r' }]
  const result = searchWorkspaceFiles(files, { query: '^needle$', useRegex: true })
  t.equal(result.totalMatches, 2)
  t.deepEqual(result.results.map(item => item.line), [2, 3])
  const replacement = createWorkspaceReplacePreview(files, { query: '^needle$', useRegex: true }, 'changed')
  t.equal(replacement.updates[0]?.content, 'head\rchanged\rchanged\r')
  t.end()
})

test('Review search includes owned inactive drafts without bypassing reads or changing ordinary read semantics', async t => {
  const saved = { 'draft.txt': 'SAVED', 'clean.txt': 'CLEAN', 'closed.txt': 'CLOSED', 'empty.txt': 'NONEMPTY' }
  const buffers = { 'draft.txt': 'UNSAVED_DRAFT', 'clean.txt': 'CLEAN', 'closed.txt': 'STALE_CLOSED', 'empty.txt': '' }
  const host = {
    _reviewMode: true,
    openedFiles: { 'draft.txt': 'draft.txt', 'clean.txt': 'clean.txt', 'empty.txt': 'empty.txt' },
    editor: { get: path => buffers[path] },
    readdir: async () => Object.fromEntries(Object.keys(saved).map(path => [path, { path }])),
    readFile: async path => saved[path]
  }
  const contents = result => Object.fromEntries(result.files.map(file => [file.path, file.content]))
  const reviewed = await collectSearchableFiles(host)
  t.deepEqual(contents(reviewed), { 'clean.txt': 'CLEAN', 'closed.txt': 'CLOSED', 'draft.txt': 'UNSAVED_DRAFT', 'empty.txt': '' }, 'only opened Review sessions overlay provider bytes, including an emptied draft')
  t.equal(searchWorkspaceFiles(reviewed.files, 'UNSAVED_DRAFT').totalMatches, 1, 'hidden draft is searchable')
  t.equal(createWorkspaceReplacePreview(reviewed.files, 'UNSAVED_DRAFT', 'CHANGED').updates[0]?.previousContent, 'UNSAVED_DRAFT', 'preview remains bound to the exact draft, not its old saved bytes')
  t.deepEqual(saved, { 'draft.txt': 'SAVED', 'clean.txt': 'CLEAN', 'closed.txt': 'CLOSED', 'empty.txt': 'NONEMPTY' }, 'search never saves a protected draft')
  host._reviewMode = false
  t.deepEqual(contents(await collectSearchableFiles(host)), saved, 'normal-mode reads retain their existing provider/active-editor contract')
  host._reviewMode = true
  let editorRead = false
  host.editor.get = () => { editorRead = true; return 'FORBIDDEN' }
  host.readFile = async () => { throw new Error('Permission denied') }
  const denied = await collectSearchableFiles(host)
  t.equal(denied.skippedFiles, 4, 'ordinary permission/read failures remain failures')
  t.equal(denied.files.length, 0, 'cached drafts cannot bypass the read boundary')
  t.equal(editorRead, false, 'no buffer is consulted when the normal read rejects')
  t.end()
})
