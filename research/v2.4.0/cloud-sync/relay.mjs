// Apache-2.0. A LOCAL single-process protocol PoC, NOT a deployable cloud service.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { SCHEMA, LIMITS } from './protocol.mjs';
const digest = value => createHash('sha256').update(value).digest('hex');
const id = value => typeof value === 'string' && /^[a-z0-9-]{1,64}$/.test(value);

export async function startRelay({ directory, sessions, now = Date.now, quota = 1_000_000 }) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const sessionMap = new Map(sessions.map(s => [digest(s.token), { owner: s.owner, write: s.write !== false, expiresAt: s.expiresAt ?? Infinity }]));
  const file = join(directory, 'encrypted-state.json');
  let records = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  // Synchronous CAS + atomic rename gives one-process serialization. Distributed CAS remains a production dependency.
  function save(next) {
    const temp = join(directory, `${randomUUID()}.tmp`);
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file); records = next;
  }
  function cleanHistory(record) { return record.history.filter(x => x.time > now() - LIMITS.retentionMs).slice(-LIMITS.history); }
  function pruneExpiredHistory() {
    const next = structuredClone(records); let changed = false;
    for (const record of Object.values(next)) { const kept = cleanHistory(record); if (kept.length !== record.history.length) { record.history = kept; changed = true; } }
    if (changed) save(next);
  }
  const server = createServer(async (req, res) => {
    const send = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value)); };
    try {
      const host = req.headers.host || '';
      if (!/^127\.0\.0\.1:\d+$/.test(host) && !/^localhost:\d+$/.test(host)) return send(403, { error: 'HOST_DENIED' });
      if (req.headers.origin && ![`http://${host}`].includes(req.headers.origin)) return send(403, { error: 'ORIGIN_DENIED' });
      const bearer = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization || '');
      const session = bearer && sessionMap.get(digest(bearer[1]));
      if (!session || session.expiresAt <= now()) return send(401, { error: 'UNAUTHORIZED' });
      pruneExpiredHistory();
      const url = new URL(req.url, 'http://localhost');
      const match = /^\/workspaces\/([a-z0-9-]{1,64})(\/history)?$/.exec(url.pathname);
      if (!match || !id(session.owner)) return send(404, { error: 'NOT_FOUND' });
      const workspace = match[1], key = `${session.owner}:${workspace}`;
      const current = records[key];
      if (req.method === 'GET') {
        if (!current || current.deleted) return send(404, { error: 'NOT_FOUND' });
        if (match[2]) return send(200, { history: cleanHistory(current) });
        return send(200, { revision: current.revision, envelope: current.envelope });
      }
      if (!['PUT', 'DELETE'].includes(req.method) || match[2]) return send(405, { error: 'METHOD_DENIED' });
      if (!session.write) return send(403, { error: 'READ_ONLY' });
      const header = req.headers['if-match'];
      if (typeof header !== 'string' || !/^(0|[1-9][0-9]*)$/.test(header) || !Number.isSafeInteger(Number(header))) return send(428, { error: 'REVISION_REQUIRED' });
      let body;
      if (req.method === 'PUT') {
        let size = 0, text = '';
        for await (const chunk of req) { size += chunk.length; if (size > LIMITS.ciphertext) return send(413, { error: 'PAYLOAD_TOO_LARGE' }); text += chunk; }
        body = JSON.parse(text);
      }
      // A second request can commit while the body is arriving: re-read CAS state here.
      const latest = records[key];
      const revision = latest?.revision || 0;
      if (Number(header) !== revision) return send(409, { error: 'REVISION_CONFLICT', revision });
      if (latest?.deleted) return send(410, { error: 'DELETED_CREATE_NEW_WORKSPACE' });
      const nextRevision = revision + 1;
      if (req.method === 'DELETE') {
        if (!latest) return send(404, { error: 'NOT_FOUND' });
        const next = structuredClone(records);
        next[key] = { revision: nextRevision, deleted: true, history: [] };
        save(next); return send(200, { revision: nextRevision });
      }
      const envelope = body?.envelope;
      if (!envelope || envelope.schema !== SCHEMA || envelope.owner !== session.owner || envelope.workspace !== workspace || envelope.revision !== nextRevision || typeof envelope.iv !== 'string' || !/^[A-Za-z0-9+/]{16}$/.test(envelope.iv) || typeof envelope.ciphertext !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.ciphertext) || envelope.ciphertext.length < 24) return send(400, { error: 'INVALID_ENVELOPE' });
      if (Object.keys(body).some(k => k !== 'envelope') || Object.keys(envelope).some(k => !['schema','owner','workspace','revision','iv','ciphertext'].includes(k))) return send(400, { error: 'METADATA_NOT_ALLOWED' });
      const history = latest ? cleanHistory(latest).concat({ revision, envelope: latest.envelope, time: now() }).slice(-LIMITS.history) : [];
      const next = structuredClone(records);
      next[key] = { revision: nextRevision, deleted: false, envelope, history };
      const owned = Object.fromEntries(Object.entries(next).filter(([k]) => k.startsWith(`${session.owner}:`)));
      if (Buffer.byteLength(JSON.stringify(owned)) > quota) return send(413, { error: 'QUOTA_EXCEEDED' });
      save(next); send(200, { revision: nextRevision });
    } catch { if (!res.headersSent) send(400, { error: 'INVALID_REQUEST' }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { endpoint: `http://127.0.0.1:${server.address().port}`, revoke: token => sessionMap.delete(digest(token)), close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}
