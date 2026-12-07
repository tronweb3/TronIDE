const assert = require('node:assert/strict')
const { test } = require('node:test')
const { encodeGistPath, gistExclusionReason } = require('../src/lib/gist-publish-policy')

test('gist export preserves unambiguous paths consumed by the existing gist loader', () => {
  for (const path of ['contracts/Storage.sol', 'nested/folder/中文.sol', '.config', 'a..b.sol', '__proto__']) {
    assert.equal(encodeGistPath(path).replace(/\.\.\./g, '/'), path)
  }
})

test('literal gist separators cannot alias nested files or silently change paths', () => {
  for (const path of ['contracts...Storage.sol', 'folder.../Storage.sol', 'nested/file...sol']) {
    assert.throws(() => encodeGistPath(path), /cannot be represented safely.*Rename it or use a workspace backup/)
  }
})

test('binary upload storage encoding cannot bypass the public gist text-only boundary', () => {
  assert.equal(gistExclusionReason('binary.bin', 'data:application/octet-stream;base64,AP8BgABB'), 'Binary or invalid UTF-8 content')
  assert.equal(gistExclusionReason('photo.png', 'data:image/png;base64,iVBORw0KGgo='), 'Binary or invalid UTF-8 content')
  assert.equal(gistExclusionReason('README.md', 'Unicode 中文 and an inline data:image/png;base64,example'), null)
})
