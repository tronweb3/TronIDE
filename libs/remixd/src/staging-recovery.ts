/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import * as fs from 'fs-extra'
import { basename, dirname, join, relative, isAbsolute, sep } from 'path'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import { execFileSync } from 'child_process'

export const isStagingPath = (path: string): boolean => path.split(/[\\/]/).some(part => /^\.env\.tronide-write-[a-f0-9]{32}$/.test(part))
const identity = (left: { dev: number, ino: number }, right: { dev: number, ino: number }): boolean => left.dev === right.dev && left.ino === right.ino

// Registry records live outside the shared source tree. Record the inode BEFORE
// copying any user content. A hard kill before that checkpoint leaves at most an
// empty file. Never infer ownership from a filename, age, or the original target.
function registryDirectory (): string {
  const uid = process.getuid ? process.getuid() : 'user'
  const directory = join(tmpdir(), `tronide-remixd-staging-${uid}`)
  try { fs.mkdirSync(directory, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  const stat = fs.lstatSync(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error('The private save recovery registry is not accessible safely.')
  return directory
}

export type StageRecord = { path: string, dev: number, ino: number, anchor: string, target: string }

export function registerStage (temp: string, owned: fs.Stats, root: string, target: string): StageRecord | undefined {
  const record = join(registryDirectory(), `${process.pid}-${randomBytes(16).toString('hex')}.json`)
  const parent = fs.statSync(dirname(temp))
  const rootStat = fs.statSync(root)
  // A second private name pins the inode across process death. Inode numbers
  // alone can be reused after an unlink and are NOT proof of crash ownership.
  const anchor = join(dirname(temp), '.env.tronide-write-' + randomBytes(16).toString('hex'))
  try { fs.linkSync(temp, anchor) } catch (error) {
    // FAT/exFAT and some network mounts cannot pin an inode. Keep atomic
    // saving available, but never reclaim these unregistered crash remnants.
    if (['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EPERM', 'EACCES'].includes(error.code)) return undefined
    throw error
  }
  let fd: number | undefined
  let saved: fs.Stats | undefined
  let complete = false
  try {
    fd = fs.openSync(record, 'wx', 0o600)
    saved = fs.fstatSync(fd)
    fs.writeFileSync(fd, JSON.stringify({ version: 2, pid: process.pid, temp, anchor, target, dev: owned.dev, ino: owned.ino, parentDev: parent.dev, parentIno: parent.ino, root, rootDev: rootStat.dev, rootIno: rootStat.ino }))
    fs.fsyncSync(fd)
    complete = true
    return { path: record, dev: saved.dev, ino: saved.ino, anchor, target }
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
    if (!complete) {
      if (saved) forgetStage({ path: record, dev: saved.dev, ino: saved.ino })
      // No user bytes have been copied yet. Unpin only our empty inode, so the
      // caller can remove its still-open leaf even when registry storage fails.
      try { if (stageHasAnchor(temp, owned, anchor) && fs.lstatSync(temp).size === 0) fs.unlinkSync(anchor) } catch (_) {}
    }
  }
}

// Only remove an inode created by this helper. On macOS the metadata copy may
// include deny-delete ACLs; remove ACLs ONLY from our disposable staged copy,
// never from the destination. No truncate/direct-write fallback is permitted.
export function stageHasAnchor (temp: string, owned: { dev: number, ino: number }, anchor: string): boolean {
  const stage = fs.lstatSync(temp)
  const pinned = fs.lstatSync(anchor)
  return stage.isFile() && pinned.isFile() && stage.nlink === 2 && pinned.nlink === 2 && identity(stage, owned) && identity(pinned, owned)
}

const snapshotMatches = (left: fs.Stats, right: fs.Stats): boolean => identity(left, right) && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs
// Startup must never discard the only copy of an interrupted new draft. Compare
// bounded buffers, not unbounded readFileSync allocations, and retain uncertain
// or concurrently changed data. Empty staging has no unique bytes to recover.
export function isDuplicateContent (temp: string, target: string): boolean {
  let left: number | undefined
  let right: number | undefined
  try {
    const before = fs.lstatSync(temp)
    if (!before.isFile()) return false
    if (!before.size) return true
    const destination = fs.lstatSync(target)
    if (!destination.isFile() || destination.size !== before.size) return false
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
    left = fs.openSync(temp, flags); right = fs.openSync(target, flags)
    if (!snapshotMatches(fs.fstatSync(left), before) || !snapshotMatches(fs.fstatSync(right), destination)) return false
    const a = Buffer.alloc(65536); const b = Buffer.alloc(65536)
    for (let offset = 0; offset < before.size; offset += a.length) {
      const length = Math.min(a.length, before.size - offset)
      if (fs.readSync(left, a, 0, length, offset) !== length || fs.readSync(right, b, 0, length, offset) !== length || !a.subarray(0, length).equals(b.subarray(0, length))) return false
    }
    return snapshotMatches(fs.lstatSync(temp), before) && snapshotMatches(fs.lstatSync(target), destination)
  } catch (_) { return false } finally {
    if (left !== undefined) { try { fs.closeSync(left) } catch (_) {} }
    if (right !== undefined) { try { fs.closeSync(right) } catch (_) {} }
  }
}

export function cleanupStage (temp: string, owned: { dev: number, ino: number }, record?: { anchor: string, target: string }, recovering = false): boolean {
  try {
    if (!record) {
      // In-process cleanup also supports filesystems without hard links. This
      // branch is NEVER used for recovery after restart; no filename heuristic.
      const stat = fs.lstatSync(temp)
      if (!identity(stat, owned) || !stat.isFile() || stat.nlink !== 1) return false
      try { fs.unlinkSync(temp) } catch (error) {
        if (process.platform !== 'darwin' || !['EPERM', 'EACCES'].includes(error.code)) throw error
        const current = fs.lstatSync(temp)
        if (!identity(current, owned) || !current.isFile() || current.nlink !== 1) return false
        execFileSync('/bin/chmod', ['-N', temp], { stdio: 'pipe' })
        const cleaned = fs.lstatSync(temp)
        if (!identity(cleaned, owned) || cleaned.nlink !== 1) return false
        fs.unlinkSync(temp)
      }
      return true
    }
    if (fs.existsSync(temp)) {
      if (!stageHasAnchor(temp, owned, record.anchor)) return false
      const beforeRecovery = recovering ? fs.lstatSync(temp) : null
      if (recovering && (!isDuplicateContent(temp, record.target) || !stageHasAnchor(temp, owned, record.anchor) || !snapshotMatches(fs.lstatSync(temp), beforeRecovery))) return false
      try { fs.unlinkSync(temp) } catch (error) {
        if (recovering || process.platform !== 'darwin' || !['EPERM', 'EACCES'].includes(error.code) || !stageHasAnchor(temp, owned, record.anchor)) throw error
        // Both links are ours: no destination/foreign link can share this ACL.
        execFileSync('/bin/chmod', ['-N', temp], { stdio: 'pipe' })
        if (!stageHasAnchor(temp, owned, record.anchor)) return false
        fs.unlinkSync(temp)
      }
    } else {
      // Rename may have committed just before SIGKILL. Remove only the anchor,
      // without changing ACLs on its now-live destination inode.
      if (!stageHasAnchor(record.target, owned, record.anchor)) return false
    }
    const pinned = fs.lstatSync(record.anchor)
    if (!identity(pinned, owned) || !pinned.isFile()) return false
    fs.unlinkSync(record.anchor)
    return true
  } catch (_) { return false }
}

export function forgetStage (record: { path: string, dev: number, ino: number }): void {
  try {
    const current = fs.lstatSync(record.path)
    if (current.isFile() && current.nlink === 1 && identity(current, record)) fs.unlinkSync(record.path)
  } catch (_) { /* Retain conservative recovery when cleanup cannot finish. */ }
}

export function recoverInterruptedStages (root: string): { reclaimed: number, retained: number } {
  const result = { reclaimed: 0, retained: 0 }
  const directory = registryDirectory()
  const rootStat = fs.statSync(root)
  for (const name of fs.readdirSync(directory)) {
    if (!/^\d+-[a-f0-9]{32}\.json$/.test(name)) continue
    const record = join(directory, name)
    try {
      const stat = fs.lstatSync(record)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192 || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) continue
      const entry = JSON.parse(fs.readFileSync(record, 'utf8'))
      if (entry.version !== 2 || !Number.isSafeInteger(entry.pid) || entry.pid < 1 || !name.startsWith(`${entry.pid}-`) || entry.root !== root || entry.rootDev !== rootStat.dev || entry.rootIno !== rootStat.ino || typeof entry.temp !== 'string' || !isStagingPath(basename(entry.temp)) || typeof entry.anchor !== 'string' || dirname(entry.anchor) !== dirname(entry.temp) || !isStagingPath(basename(entry.anchor)) || entry.anchor === entry.temp || typeof entry.target !== 'string' || dirname(entry.target) !== dirname(entry.temp) || isStagingPath(entry.target)) continue
      // Only ESRCH proves a process is gone. EPERM and PID reuse retain data.
      try { process.kill(entry.pid, 0); continue } catch (error) { if (error.code !== 'ESRCH') continue }
      const child = relative(root, entry.temp)
      if (!child || isAbsolute(child) || child.split(sep)[0] === '..' || fs.realpathSync(dirname(entry.temp)) !== dirname(entry.temp)) continue
      const parent = fs.statSync(dirname(entry.temp))
      if (parent.dev !== entry.parentDev || parent.ino !== entry.parentIno) continue
      if (cleanupStage(entry.temp, entry, entry, true)) {
        forgetStage({ path: record, dev: stat.dev, ino: stat.ino })
        result.reclaimed++
      } else result.retained++
    } catch (_) { /* Unknown, stale or changed objects are never deleted by name. */ }
  }
  return result
}
