import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fork } from 'node:child_process';
import { startRelay } from '../cloud-sync/relay.mjs';
import { CloudClient, newProjectKey, exportProjectKey, importProjectKey, encryptProject, decryptProject, LIMITS, validateProject } from '../cloud-sync/protocol.mjs';

const sample = n => ({ name: 'Research workspace', files: [{ path: 'contracts/Example.sol', content: `// version ${n}\npragma solidity ^0.8.20; contract Example { uint public value = ${n}; }` }] });
const token = () => randomBytes(32).toString('base64url');
test('C01 encrypted sync: independent devices, durable state and failure boundaries', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tronide-cloud-research-'));
  let clock = Date.now();
  const ownerToken = token(), secondToken = token(), readerToken = token(), otherToken = token(), expiredToken = token();
  const sessions = [{ token: ownerToken, owner: 'alice' }, { token: secondToken, owner: 'alice' }, { token: readerToken, owner: 'alice', write: false }, { token: otherToken, owner: 'bob' }, { token: expiredToken, owner: 'alice', expiresAt: clock - 1 }];
  let relay = await startRelay({ directory, sessions, now: () => clock });
  t.after(async () => { await relay.close(); });
  const key = await newProjectKey();
  const rawKey = await exportProjectKey(key);
  const options = () => ({ endpoint: relay.endpoint, token: ownerToken, owner: 'alice', workspace: 'project-one', key });
  const a = new CloudClient(options());
  let b = new CloudClient({ ...options(), token: secondToken, key: await importProjectKey(await exportProjectKey(key)) });

  await t.test('encrypted upload and independent process restore byte-identical source', async () => {
    await a.push(sample(1));
    const result = await new Promise((resolve, reject) => {
      const child = fork(new URL('../cloud-sync/device-worker.mjs', import.meta.url), [], { stdio: ['ignore','ignore','inherit','ipc'] });
      child.once('error', reject); child.once('message', resolve); child.once('exit', code => { if (code) reject(new Error('device failed')); });
      child.send({ ...options(), key: undefined, token: secondToken, rawKey });
    });
    assert.deepEqual(result.project, sample(1)); assert.equal(result.revision, 1);
  });
  await t.test('relay persists ciphertext only and restart keeps the project', async () => {
    const raw = await readFile(join(directory, 'encrypted-state.json'), 'utf8');
    for (const secret of [ownerToken, await exportProjectKey(key), 'Research workspace', 'pragma solidity', 'Example.sol']) assert.equal(raw.includes(secret), false);
    await relay.close(); relay = await startRelay({ directory, sessions, now: () => clock });
    a.endpoint = relay.endpoint; b.endpoint = relay.endpoint;
    assert.deepEqual(await b.pull(), sample(1));
  });
  await t.test('simultaneous updates have exactly one winner and preserve losing work', async () => {
    await a.pull(); await b.pull();
    const results = await Promise.allSettled([a.push(sample(2)), b.push(sample(3))]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const failure = results.find(r => r.status === 'rejected'); assert.equal(failure.reason.status, 409);
    const loser = a.pending ? a : b;
    assert.ok(loser.pending); const pending = structuredClone(loser.pending.project);
    await loser.pull(); await assert.rejects(loser.retryPending(), /EXPLICIT_MERGE_REQUIRED/);
    assert.deepEqual(loser.pending.project, pending);
  });
  await t.test('offline update is retained and explicitly retried after reconnect', async () => {
    const device = new CloudClient(options()); await device.pull();
    device.endpoint = 'http://127.0.0.1:1';
    await assert.rejects(device.push(sample(4))); assert.deepEqual(device.pending.project, sample(4));
    device.endpoint = relay.endpoint; await device.retryPending(); assert.equal(device.pending, undefined);
    assert.deepEqual(await a.pull(), sample(4));
  });
  await t.test('wrong key, modified ciphertext and wrong workspace context fail closed', async () => {
    const envelope = await encryptProject(sample(1), key, { owner: 'alice', workspace: 'project-one', revision: 1 });
    const context = { owner: 'alice', workspace: 'project-one', revision: 1 };
    await assert.rejects(decryptProject(envelope, await newProjectKey(), context));
    const bad = structuredClone(envelope); bad.ciphertext = (bad.ciphertext[0] === 'A' ? 'B' : 'A') + bad.ciphertext.slice(1);
    await assert.rejects(decryptProject(bad, key, context));
    await assert.rejects(decryptProject(envelope, key, { ...context, workspace: 'another' }), /CONTEXT_MISMATCH/);
    const wrong = new CloudClient({ ...options(), key: await newProjectKey() });
    await assert.rejects(wrong.pull()); assert.equal(wrong.revision, 0);
  });
  await t.test('same input gets fresh IV and different ciphertext', async () => {
    const context = { owner: 'alice', workspace: 'project-one', revision: 1 };
    const first = await encryptProject(sample(1), key, context), second = await encryptProject(sample(1), key, context);
    assert.notEqual(first.iv, second.iv); assert.notEqual(first.ciphertext, second.ciphertext);
  });
  await t.test('a previously synchronized device rejects authenticated older revisions', async () => {
    const context = { owner: 'alice', workspace: 'project-one', revision: 1 };
    const envelope = await encryptProject(sample(1), key, context);
    const client = new CloudClient(options()); client.revision = 2;
    client.request = async () => ({ revision: 1, envelope });
    await assert.rejects(client.pull(), /REVISION_ROLLBACK/);
    assert.equal(client.revision, 2);
  });
  await t.test('unknown/expired tokens, cross-owner access, reader writes and revoked sessions denied', async () => {
    await assert.rejects(new CloudClient({ ...options(), token: token() }).pull(), { status: 401 });
    await assert.rejects(new CloudClient({ ...options(), token: expiredToken }).pull(), { status: 401 });
    await assert.rejects(new CloudClient({ ...options(), token: otherToken, owner: 'bob' }).pull(), { status: 404 });
    const reader = new CloudClient({ ...options(), token: readerToken }); await reader.pull();
    await assert.rejects(reader.push(sample(5)), { status: 403 });
    relay.revoke(readerToken); await assert.rejects(reader.pull(), { status: 401 });
  });
  await t.test('source-only boundary rejects credentials, traversal, duplicates and oversize', () => {
    for (const path of ['../secret.sol', '/tmp/a.sol', '.env', '.env.local', 'keys/a.pem', '.git/config']) assert.throws(() => validateProject({ name: 'x', files: [{ path, content: 'x' }] }));
    assert.throws(() => validateProject({ ...sample(1), apiKey: 'synthetic-test-value' }));
    assert.throws(() => validateProject({ name: 'x', files: [{ path: 'config.js', content: 'const apiKey = "synthetic-test-value"' }] }), /SENSITIVE_CONTENT/);
    assert.throws(() => validateProject({ name: 'x', files: [sample(1).files[0], sample(1).files[0]] }), /UNSAFE_PATH/);
    assert.throws(() => validateProject({ name: 'x', files: [{ path: 'a.sol', content: 'x'.repeat(LIMITS.plaintext) }] }), /PROJECT_TOO_LARGE/);
  });
  await t.test('bounded history supports explicit restore as a NEW revision', async () => {
    await a.pull(); for (let i = 5; i <= 11; i++) await a.push(sample(i));
    const { history } = await a.request('GET', undefined, '/history'); assert.equal(history.length, LIMITS.history);
    const old = history[0]; const previous = await decryptProject(old.envelope, key, { owner: 'alice', workspace: 'project-one', revision: old.revision });
    const revision = a.revision; await a.push(previous); assert.equal(a.revision, revision + 1); assert.deepEqual(await a.pull(), previous);
    clock += LIMITS.retentionMs + 1;
    assert.deepEqual((await a.request('GET', undefined, '/history')).history, []);
    const disk = JSON.parse(await readFile(join(directory, 'encrypted-state.json'), 'utf8')); assert.deepEqual(disk['alice:project-one'].history, []);
  });
  await t.test('quota failure does not advance revision or erase pending work', async () => {
    const small = await startRelay({ directory: await mkdtemp(join(tmpdir(), 'tronide-cloud-quota-')), sessions, quota: 150 });
    try { const c = new CloudClient({ ...options(), endpoint: small.endpoint }); await assert.rejects(c.push(sample(1)), { status: 413 }); assert.equal(c.revision, 0); assert.ok(c.pending); }
    finally { await small.close(); }
  });
  await t.test('deletion removes data and stale clients cannot resurrect the workspace', async () => {
    await a.pull(); await b.pull(); await a.remove();
    await assert.rejects(b.push(sample(99)), { status: 409 });
    await assert.rejects(a.push(sample(99)), { status: 410 });
    const disk = JSON.parse(await readFile(join(directory, 'encrypted-state.json'), 'utf8'));
    assert.equal(disk['alice:project-one'].deleted, true); assert.equal(disk['alice:project-one'].envelope, undefined); assert.deepEqual(disk['alice:project-one'].history, []);
  });
});
