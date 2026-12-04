'use strict'
const test = require('tape')
const JSZip = require('jszip')
const { populateWorkspaceBackup } = require('../src/lib/workspace-backup-name')
const { planRestore } = require('../src/assets/plugins/restorebackupzip/restore-app')

test('workspace ZIP retains empty directories, Unicode text and binary bytes', async t => {
  const zip = new JSZip()
  const provider = { async copyFolderToJson (root, file, folder) {
    folder({ path: '.workspaces/qa' })
    folder({ path: 'contracts' })
    folder({ path: '空目录/子目录' })
    file({ path: '中文.md', content: '# 说明\n needle padded \n' })
    file({ path: 'bytes.bin', content: 'data:application/octet-stream;base64,AP8B' })
  } }
  await populateWorkspaceBackup(zip, provider, 'qa')
  const downloaded = await JSZip.loadAsync(await zip.generateAsync({ type: 'nodebuffer' }))
  t.ok(downloaded.files['.workspaces/qa/contracts/'].dir, 'empty directory has a ZIP entry')
  t.ok(downloaded.files['.workspaces/qa/空目录/子目录/'].dir, 'nested Unicode empty directory retained')
  t.equal(await downloaded.file('.workspaces/qa/中文.md').async('string'), '# 说明\n needle padded \n', 'exact text and whitespace')
  t.deepEqual([...await downloaded.file('.workspaces/qa/bytes.bin').async('uint8array')], [0, 255, 1], 'binary data decoded without corruption')
  const plan = planRestore(Object.values(downloaded.files).map(file => ({ filename: file.name, directory: file.dir })), 'qa.zip')
  t.equal(plan.length, 1, 'restore planner recognizes exactly one workspace')
  t.ok(plan[0].entries.some(entry => entry.path === 'contracts' && entry.directory), 'empty directory reaches restore plan')
  const empty = new JSZip()
  await populateWorkspaceBackup(empty, { async copyFolderToJson () {} }, 'empty')
  t.equal(planRestore(Object.values(empty.files).map(file => ({ filename: file.name, directory: file.dir })), 'empty.zip')[0].name, 'empty', 'even a completely empty workspace is restorable')
  t.end()
})

test('workspace ZIP snapshot overrides preserve both binary decoding and empty folders', async t => {
  const zip = new JSZip()
  const provider = { async copyFolderToJson (root, file, folder) {
    folder({ path: 'empty' })
    file({ path: 'visible.txt', content: 'old' })
    file({ path: 'bytes.bin', content: 'data:application/octet-stream;base64,AA==' })
    file({ path: 'unchanged.txt', content: 'unchanged' })
  } }
  await populateWorkspaceBackup(zip, provider, 'qa', (path, content) => {
    if (path === 'visible.txt') return '\ufeffVISIBLE\n'
    if (path === 'bytes.bin') return 'data:application/octet-stream;base64,AP8B'
    return content
  })
  const downloaded = await JSZip.loadAsync(await zip.generateAsync({ type: 'nodebuffer' }))
  t.ok(downloaded.files['.workspaces/qa/empty/'].dir, 'snapshot does not remove empty folders')
  t.equal(await downloaded.file('.workspaces/qa/visible.txt').async('string'), '\ufeffVISIBLE\n', 'current BOM/text snapshot is retained')
  t.deepEqual([...await downloaded.file('.workspaces/qa/bytes.bin').async('uint8array')], [0, 255, 1], 'current binary snapshot follows the same byte decoder')
  t.equal(await downloaded.file('.workspaces/qa/unchanged.txt').async('string'), 'unchanged', 'other files remain unchanged')
  t.end()
})

test('workspace ZIP preserves literal text data URLs rather than interpreting their contents', async t => {
  const texts = [
    'data:text/plain;base64,T1JJR0lOQUw=',
    'data:application/json;base64,eyJuIjoxfQ==',
    'data:application/octet-stream;base64,VGV4dCBmaWxl',
    'data:text/plain;base64,not base64!'
  ]
  const zip = new JSZip()
  await populateWorkspaceBackup(zip, { async copyFolderToJson (root, file) {
    texts.forEach((content, index) => file({ path: `${index}.txt`, content }))
    file({ path: 'binary.bin', content: 'data:application/octet-stream;base64,AP8B' })
  } }, 'literal')
  const downloaded = await JSZip.loadAsync(await zip.generateAsync({ type: 'nodebuffer' }))
  for (const [index, content] of texts.entries()) {
    t.equal(await downloaded.file(`.workspaces/literal/${index}.txt`).async('string'), content, `literal ${index} is unchanged in the actual ZIP`)
  }
  t.deepEqual([...await downloaded.file('.workspaces/literal/binary.bin').async('uint8array')], [0, 255, 1], 'uploaded non-UTF-8 binary still has its original bytes')
  t.end()
})
