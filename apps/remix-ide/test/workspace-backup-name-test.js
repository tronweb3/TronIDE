'use strict'

const assert = require('assert')
const { workspaceBackupName, workspaceBackupPath } = require('../src/lib/workspace-backup-name')
const now = new Date('2026-09-07T06:30:45.123Z')
assert.strictEqual(workspaceBackupName('qa-fresh-1', now), 'tronideBackup-qa-fresh-1-20260907T063045123Z.zip')
assert.notStrictEqual(workspaceBackupName('one', now), workspaceBackupName('two', now))
assert.notStrictEqual(workspaceBackupName('one', now), workspaceBackupName('one', new Date(now.getTime() + 1)))
// eslint-disable-next-line no-control-regex
assert.ok(!/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(workspaceBackupName(' ../bad:name?*\\/\u0000 ', now)))
assert.ok(Buffer.byteLength(workspaceBackupName('🧪'.repeat(500), now)) < 255)
assert.ok(workspaceBackupName('', now).includes('-workspace-'))
assert.ok(workspaceBackupName('CON', now).startsWith('tronideBackup-CON-'))
assert.strictEqual(workspaceBackupPath('中文 workspace', '/contracts/审计.sol'), '.workspaces/中文 workspace/contracts/审计.sol')
for (const [workspace, file] of [['', 'a'], ['../x', 'a'], ['x', '../a'], ['x', 'a/./b'], ['x', ''], ['x', 'a\\b']]) {
  assert.throws(() => workspaceBackupPath(workspace, file), /Invalid workspace backup path/)
}
console.log('workspace backup names and archive paths: 14 assertions passed')
