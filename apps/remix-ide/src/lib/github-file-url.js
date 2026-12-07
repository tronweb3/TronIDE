/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')

function assertSafeGithubRepoPath (path) {
  const parts = String(path || '').split('/')
  // eslint-disable-next-line no-control-regex -- URL paths must not contain controls or backslashes.
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\u0000-\u001f\u007f]/.test(part))) throw uiError('Invalid GitHub file path')
  return parts.join('/')
}

function parseGithubUrl (input) {
  const source = String(input || '').trim()
  let url
  try { url = new URL(source) } catch (_) {}
  if (!url || url.origin !== 'https://github.com' || url.username || url.password) {
    throw uiError('Use a GitHub file URL like https://github.com/owner/repo/blob/branch/path.sol')
  }
  // Validate the original path, before URL normalizes dot segments. Query and
  // fragment select a GitHub view/line, not a different repository file.
  const rawPath = source.match(/^https:\/\/[^/?#]+(\/[^?#]*)/i)?.[1] || ''
  let parts
  try { parts = rawPath.slice(1).split('/').map(decodeURIComponent) } catch (_) { throw uiError('Invalid GitHub file path') }
  if (parts.some(part => part.includes('/'))) throw uiError('Invalid GitHub file path')
  assertSafeGithubRepoPath(parts.join('/'))
  const [owner, repository, kind, branch, ...path] = parts
  const repo = repository?.replace(/\.git$/, '')
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(owner) || !/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || !['blob', 'tree'].includes(kind) || !branch || !path.length) {
    throw uiError('Use a GitHub file URL like https://github.com/owner/repo/blob/branch/path.sol')
  }
  return { owner, repo, branch, path: path.join('/') }
}

const encodeGithubPath = path => String(path).split('/').map(encodeURIComponent).join('/')

// GitHub browser URLs do not delimit a slash-containing ref from the file
// path. Resolve branch heads before tags, retaining the namespace for every
// later file/raw read. Ordinary branch files still reuse their first response.
// Diagnose access once before probing refs. Never guess a write destination
// from an access, overload or transport failure, or cache failures across actions.
async function resolveGithubUrl (input, request) {
  const target = parseGithubUrl(input)
  if (/^[a-f0-9]{40}$/i.test(target.branch)) return target
  const readRef = 'refs/heads/' + target.branch
  let contentsError
  const isMissing = error => error?.status === 404 && !['repository_not_selected', 'installation_required'].includes(error.code)
  try {
    const contents = await request(`/repos/${target.owner}/${target.repo}/contents/${encodeGithubPath(target.path)}?ref=${encodeURIComponent(readRef)}`)
    return { ...target, readRef, contents }
  } catch (error) {
    if (!isMissing(error)) throw error
    contentsError = error
  }
  try {
    // Branch names cannot coexist with their slash-prefix descendants. Check
    // the head, not a tag of the same name, before ruling out longer branches.
    const root = await request(`/repos/${target.owner}/${target.repo}/contents?ref=${encodeURIComponent(readRef)}`, { refProbe: true })
    if (Array.isArray(root)) return { ...target, readRef, contentsError }
  } catch (error) {
    if (!isMissing(error)) throw error
  }
  const parts = [target.branch, ...target.path.split('/')]
  for (const namespace of ['heads', 'tags']) {
    for (let split = parts.length - 1; split >= (namespace === 'heads' ? 2 : 1); split--) {
      const branch = parts.slice(0, split).join('/')
      const readRef = 'refs/' + namespace + '/' + branch
      try {
        const root = await request(`/repos/${target.owner}/${target.repo}/contents?ref=${encodeURIComponent(readRef)}`, { refProbe: true })
        if (Array.isArray(root)) return { ...target, branch, readRef, path: parts.slice(split).join('/') }
      } catch (error) {
        // Only a missing ref can advance resolution. An access/transport
        // failure must never redirect an intended branch write to a tag.
        if (!isMissing(error)) throw error
      }
    }
  }
  return { ...target, readRef, contentsError }
}

module.exports = { assertSafeGithubRepoPath, parseGithubUrl, resolveGithubUrl, encodeGithubPath }
