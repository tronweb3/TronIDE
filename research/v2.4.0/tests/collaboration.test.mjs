import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';

// Transport-independent CRDT feasibility only. This is not a live Ace binding,
// cloud room, authentication layer or permission to compile/deploy remote edits.
const base = 'pragma solidity ^0.8.20;\ncontract Shared {}\n';
function pair() {
  const a = new Y.Doc(), b = new Y.Doc();
  a.getText('source').insert(0, base);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return [a, b];
}
test('C01 CRDT concurrent offline edits converge without losing either change', () => {
  const [a,b] = pair();
  try {
    a.getText('source').insert(0, '// Alice edit\n');
    b.getText('source').insert(b.getText('source').length, '// Bob edit\n');
    const ua = Y.encodeStateAsUpdate(a), ub = Y.encodeStateAsUpdate(b);
    Y.applyUpdate(a, ub); Y.applyUpdate(b, ua);
    assert.equal(a.getText('source').toString(), b.getText('source').toString());
    assert.ok(a.getText('source').toString().includes('// Alice edit'));
    assert.ok(a.getText('source').toString().includes('// Bob edit'));
    const c = new Y.Doc(); Y.applyUpdate(c, Y.encodeStateAsUpdate(a));
    assert.equal(c.getText('source').toString(), a.getText('source').toString()); c.destroy();
  } finally { a.destroy(); b.destroy(); }
});
test('C01 CRDT duplicate/out-of-order updates are idempotent and converge', () => {
  const [a,b] = pair(); const updates = [];
  try {
    a.on('update', update => updates.push(update));
    a.getText('source').insert(0, '// 1\n'); a.getText('source').insert(0, '// 2\n');
    Y.applyUpdate(b, updates[1]); Y.applyUpdate(b, updates[0]); Y.applyUpdate(b, updates[1]);
    assert.equal(b.getText('source').toString(), a.getText('source').toString());
  } finally { a.destroy(); b.destroy(); }
});
test('C01 per-author undo does not undo another participant edit', () => {
  const [a,b] = pair();
  try {
    const undo = new Y.UndoManager(a.getText('source'), { trackedOrigins: new Set(['alice']), captureTimeout: 0 });
    a.transact(() => a.getText('source').insert(0, '// Alice edit\n'), 'alice');
    b.transact(() => b.getText('source').insert(b.getText('source').length, '// Bob edit\n'), 'bob');
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b), 'remote');
    undo.undo();
    assert.equal(a.getText('source').toString().includes('// Alice edit'), false);
    assert.equal(a.getText('source').toString().includes('// Bob edit'), true);
    undo.destroy();
  } finally { a.destroy(); b.destroy(); }
});
