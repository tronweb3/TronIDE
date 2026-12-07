/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import * as fs from 'fs-extra'
import { dirname, join } from 'path'
import { randomBytes } from 'crypto'
import { execFileSync } from 'child_process'
import { registerStage, cleanupStage, forgetStage, StageRecord, stageHasAnchor } from './staging-recovery'

function targetStat (path: string): fs.Stats | null {
  try { return fs.lstatSync(path) } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function sameTarget (left: fs.Stats | null, right: fs.Stats | null): boolean {
  if (!left || !right) return left === right
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs && left.mode === right.mode && left.uid === right.uid && left.gid === right.gid
}

// Stage and replace in one synchronous queued turn. Browser list/watch calls
// cannot interleave with the staging file. SIGKILL may leave that owned temp
// file, but never truncates the destination. No unsafe direct-write fallback.
export function atomicWriteFile (path: string, content: string, validate: () => boolean | void, root: string = dirname(path)): boolean {
  const before = targetStat(path)
  if (before) {
    if (before.nlink !== 1) throw new Error('Atomic saving does not support files with multiple hard links.')
    if (!before.isFile() || before.isSymbolicLink()) throw new Error('Only regular files can be replaced.')
    if (!(before.mode & 0o222)) throw new Error('Cannot write a read-only file.')
    fs.accessSync(path, fs.constants.W_OK)
  }
  const parent = fs.statSync(dirname(path))
  // A leftover from a hard kill must remain excluded by the shared AI/export
  // credential-path policy even when its original file name was private.
  const temp = join(dirname(path), '.env.tronide-write-' + randomBytes(16).toString('hex'))
  let fd: number | undefined
  let owned: fs.Stats | undefined
  let record: StageRecord | undefined
  try {
    fd = fs.openSync(temp, 'wx', before ? 0o600 : 0o666)
    owned = fs.fstatSync(fd)
    record = registerStage(temp, owned, root, path)
    if (before) {
      // Node copyFile does not preserve macOS ACLs or Linux ACLs/xattrs.
      // Require the system metadata-preserving copier rather than silently
      // broadening permissions on replacement; never fall back to truncation.
      if (process.platform === 'linux') {
        execFileSync('cp', ['--preserve=mode,ownership,xattr', '--', path, temp], { stdio: 'pipe' })
      } else if (process.platform === 'darwin') {
        execFileSync('/bin/cp', ['-p', path, temp], { stdio: 'pipe' })
      } else if (process.platform === 'win32') {
        fs.copyFileSync(path, temp)
      } else {
        throw new Error('Atomic saving cannot preserve file metadata on this platform.')
      }
      const copied = fs.lstatSync(temp)
      if (copied.dev !== owned.dev || copied.ino !== owned.ino) throw new Error('The staged file changed while copying metadata.')
      fs.ftruncateSync(fd, 0)
    }
    fs.writeFileSync(fd, content, 'utf8')
    const metadata = fs.fstatSync(fd)
    if (before && (before.uid !== metadata.uid || before.gid !== metadata.gid)) fs.fchownSync(fd, before.uid, before.gid)
    // Retain ordinary rwx permissions, not setuid/setgid bits on edited data.
    if (before) fs.fchmodSync(fd, before.mode & 0o777)
    fs.fsyncSync(fd)
    fs.closeSync(fd); fd = undefined
    if (validate() === false) return false
    const nowParent = fs.statSync(dirname(path))
    if (parent.dev !== nowParent.dev || parent.ino !== nowParent.ino || !sameTarget(before, targetStat(path))) throw new Error('The destination changed before the write completed.')
    const staged = fs.lstatSync(temp)
    if (staged.dev !== owned.dev || staged.ino !== owned.ino || !staged.isFile() || (record ? !stageHasAnchor(temp, owned, record.anchor) : staged.nlink !== 1)) throw new Error('The staged file changed before the write completed.')
    fs.renameSync(temp, path)
    return true
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch (_) {} }
    if (owned && cleanupStage(temp, owned, record) && record) forgetStage(record)
  }
}
