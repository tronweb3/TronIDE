// Apache-2.0. Research-only, no import from the production browser bundle.
// Web Crypto primitives also work in browser contexts; the relay never receives the key.
import { webcrypto } from 'node:crypto';
const crypto = webcrypto;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
export const SCHEMA = 'tronide-cloud-spike/1';
export const LIMITS = Object.freeze({ files: 200, plaintext: 128 * 1024, ciphertext: 192 * 1024, history: 5, retentionMs: 7 * 86400_000 });
const b64 = data => Buffer.from(data).toString('base64');
const bytes = text => Buffer.from(text, 'base64');

export function validateProject(project) {
  if (!project || typeof project.name !== 'string' || project.name.length > 100 || !Array.isArray(project.files) || project.files.length > LIMITS.files) throw new Error('INVALID_PROJECT');
  if (Object.keys(project).some(k => !['name', 'files'].includes(k))) throw new Error('UNEXPECTED_PROJECT_METADATA');
  const paths = new Set();
  for (const file of project.files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') throw new Error('INVALID_FILE');
    if (Object.keys(file).some(k => !['path', 'content'].includes(k))) throw new Error('UNEXPECTED_FILE_METADATA');
    if (!/^[A-Za-z0-9_./ -]+$/.test(file.path) || file.path.length > 200 || file.path.startsWith('/') || file.path.split('/').some(p => !p || p === '.' || p === '..') || paths.has(file.path)) throw new Error('UNSAFE_PATH');
    // Defense-in-depth for a source-only export, not a guarantee of finding every secret.
    if (/(^|\/)(\.env(?:\..*)?|\.git|node_modules|credentials|wallet|keystore)(\/|$)/i.test(file.path) || /\.(pem|key|p12|pfx)$/i.test(file.path)) throw new Error('SENSITIVE_FILE');
    if (/(?:private[_ -]?key|api[_ -]?key|mnemonic|seed[_ -]?phrase|access[_ -]?token)\s*["']?\s*[:=]\s*["'][^"']{8,}["']/i.test(file.content) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(file.content)) throw new Error('SENSITIVE_CONTENT');
    paths.add(file.path);
  }
  if (encoder.encode(JSON.stringify(project)).length > LIMITS.plaintext) throw new Error('PROJECT_TOO_LARGE');
  return project;
}
export async function newProjectKey() { return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']); }
export async function exportProjectKey(key) { return b64(await crypto.subtle.exportKey('raw', key)); }
export async function importProjectKey(raw) { return crypto.subtle.importKey('raw', bytes(raw), 'AES-GCM', false, ['encrypt', 'decrypt']); }
const aad = metadata => encoder.encode(JSON.stringify([SCHEMA, metadata.owner, metadata.workspace, metadata.revision]));
function checkContext(metadata) {
  if (!metadata || !/^[a-z0-9-]{1,64}$/.test(metadata.owner) || !/^[a-z0-9-]{1,64}$/.test(metadata.workspace) || !Number.isSafeInteger(metadata.revision) || metadata.revision < 1) throw new Error('INVALID_CONTEXT');
}
export async function encryptProject(project, key, metadata) {
  validateProject(project); checkContext(metadata);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(metadata), tagLength: 128 }, key, encoder.encode(JSON.stringify(project)));
  return { schema: SCHEMA, ...metadata, iv: b64(iv), ciphertext: b64(ciphertext) };
}
export async function decryptProject(envelope, key, expected) {
  checkContext(expected);
  if (envelope.schema !== SCHEMA || ['owner', 'workspace', 'revision'].some(k => envelope[k] !== expected[k])) throw new Error('CONTEXT_MISMATCH');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(envelope.iv), additionalData: aad(expected), tagLength: 128 }, key, bytes(envelope.ciphertext));
  return validateProject(JSON.parse(decoder.decode(plaintext)));
}

export class CloudClient {
  constructor({ endpoint, token, owner, workspace, key }) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('INSECURE_ENDPOINT');
    if (url.username || url.password || url.search || url.hash) throw new Error('UNSAFE_ENDPOINT');
    Object.assign(this, { endpoint: endpoint.replace(/\/$/, ''), token, owner, workspace, key, revision: 0, pending: undefined });
  }
  async request(method, body, suffix = '') {
    const response = await fetch(`${this.endpoint}/workspaces/${encodeURIComponent(this.workspace)}${suffix}`, { method, redirect: 'error', headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', 'If-Match': String(this.revision) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || `HTTP_${response.status}`); error.status = response.status; error.revision = data.revision; throw error; }
    return data;
  }
  async pull() {
    const data = await this.request('GET');
    if (!Number.isSafeInteger(data.revision) || data.revision < this.revision) throw new Error('REVISION_ROLLBACK');
    const project = await decryptProject(data.envelope, this.key, { owner: this.owner, workspace: this.workspace, revision: data.revision });
    // Authentication and integrity must pass BEFORE advancing the trusted local cursor.
    this.revision = data.revision;
    return project;
  }
  async push(project) {
    const snapshot = structuredClone(validateProject(project));
    const envelope = await encryptProject(snapshot, this.key, { owner: this.owner, workspace: this.workspace, revision: this.revision + 1 });
    this.pending = { project: snapshot, baseRevision: this.revision };
    const result = await this.request('PUT', { envelope });
    this.revision = result.revision;
    this.pending = undefined;
    return result;
  }
  async retryPending() {
    if (!this.pending) throw new Error('NO_PENDING_UPDATE');
    if (this.pending.baseRevision !== this.revision) throw new Error('EXPLICIT_MERGE_REQUIRED');
    return this.push(this.pending.project);
  }
  async remove() { const result = await this.request('DELETE'); this.revision = result.revision; this.pending = undefined; return result; }
}
