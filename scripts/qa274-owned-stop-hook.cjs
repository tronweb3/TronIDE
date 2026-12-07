/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const fs = require('node:fs'); const path = require('node:path')
const root = process.env.QA274_OWNED_ROOT
if (!root || fs.readFileSync(path.join(root, 'OWNED-QA274'), 'utf8') !== 'QA274 isolated signal test') throw new Error('Not an owned QA274 fixture')
const checkpoint = path.join(root, 'checkpoint.json'); const release = path.join(root, 'release')
const write = fs.writeFileSync; const rename = fs.renameSync; let used = false
function hold (phase) {
  if (used || process.env.QA274_PHASE !== phase) return
  used = true; write(checkpoint, JSON.stringify({ pid: process.pid, phase }))
  const start = Date.now(); const buffer = new Int32Array(new SharedArrayBuffer(4))
  while (!fs.existsSync(release)) { if (Date.now() - start > 15000) throw new Error('Owned stage hold timed out'); Atomics.wait(buffer, 0, 0, 10) }
}
fs.writeFileSync = function (fd, ...args) {
  if (typeof fd === 'number' && process.env.QA274_PHASE === 'partial-stage' && !used && Buffer.byteLength(String(args[0])) >= Number(process.env.QA274_MIN_WRITE_BYTES || 0)) { fs.writeSync(fd, 'partial', 0, 'utf8'); hold('partial-stage') }
  return write.call(this, fd, ...args)
}
fs.renameSync = function (from, to) {
  if (String(from).includes('.tronide-write-') && to === path.join(root, 'README.md')) hold('before-rename')
  return rename.call(this, from, to)
}
