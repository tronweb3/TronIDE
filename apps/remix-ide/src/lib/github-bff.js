/*
 * Copyright © 2026 TronIDE
 *
 * Licensed under the Apache License, Version 2.0 (the "License").
 */

'use strict'

import * as githubAuth from './github-auth.js'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')
const { githubOverloadError, githubResponseError, assertGithubRequestBody } = require('./github-overload')

const BFF_BASE_URL = String(process.env.TRONIDE_GITHUB_BFF_ORIGIN || '').replace(/\/+$/, '')
const invalidatedResponses = new WeakSet()

function messageOrigin (baseUrl) {
  if (!baseUrl) return ''
  try {
    return new URL(baseUrl).origin
  } catch (_error) {
    return ''
  }
}

export const GITHUB_BFF = {
  // The legacy environment-variable name says "origin", but the configured
  // value may include a reverse-proxy path prefix.
  baseUrl: BFF_BASE_URL,
  messageOrigin: messageOrigin(BFF_BASE_URL),
  sessionHeader: 'X-TronIDE-Session'
}

function bffUrl (path) {
  const normalized = String(path || '')
  if (!GITHUB_BFF.baseUrl || !GITHUB_BFF.messageOrigin) throw uiError('GitHub BFF is not configured.')
  if (!normalized.startsWith('/')) throw uiError('GitHub BFF path must be absolute.')
  return GITHUB_BFF.baseUrl + normalized
}

function sessionHeaders (session, headers) {
  const result = new Headers(headers || {})
  const handle = String(session || '').trim()
  if (handle) result.set(GITHUB_BFF.sessionHeader, handle)
  return result
}

function retryContextError (session, signal) {
  if (signal && signal.aborted) return new DOMException('The request was aborted.', 'AbortError')
  if (githubAuth.getSession() !== session) return uiError('GitHub connection changed. Try again with the current account.')
  return null
}

function waitForRetry (ms, session, signal) {
  return new Promise((resolve, reject) => {
    let timer
    const finish = () => {
      window.clearTimeout(timer)
      githubAuth.offChange(changed)
      if (signal) signal.removeEventListener('abort', changed)
      const error = retryContextError(session, signal)
      if (error) reject(error)
      else resolve()
    }
    const changed = () => { if (retryContextError(session, signal)) finish() }
    githubAuth.onChange(changed)
    if (signal) signal.addEventListener('abort', changed, { once: true })
    timer = window.setTimeout(finish, ms)
    changed()
  })
}

/**
 * Make a request to the TronIDE BFF with the current opaque session handle.
 * @param {string} path
 * @param {RequestInit & { session?: string }} [options]
 */
export async function request (path, options = {}) {
  if (path.startsWith('/api/')) assertGithubRequestBody(options.body)
  const session = options.session === undefined ? githubAuth.getSession() : options.session
  const init = Object.assign({}, options, {
    headers: sessionHeaders(session, options.headers),
    redirect: 'error'
  })
  delete init.session
  const url = bffUrl(path)
  const retryable = String(init.method || 'GET').toUpperCase() === 'GET' &&
    /^(?:\/(?:session|installations|repository-access)(?:\?|$)|\/api\/)/.test(path)
  for (let attempt = 0; ; attempt++) {
    if (init.signal && init.signal.aborted) throw new DOMException('The request was aborted.', 'AbortError')
    const response = await window.fetch(url, init)
    // An old response must not invalidate a newer connection.
    if (response.status === 401 && session && githubAuth.getSession() === session) {
      invalidatedResponses.add(response)
      githubAuth.clearSession()
    }
    if (!retryable || attempt >= 2 || response.status !== 503) return response
    const payload = await response.clone().json().catch(() => null)
    const overload = githubOverloadError(response.status, payload, response.headers)
    if (!overload || overload.retryAfterSeconds > 5) return response
    await waitForRetry(Math.min(5000, overload.retryAfterSeconds * 1000 + Math.random() * 250), session, init.signal)
    const error = retryContextError(session, init.signal)
    if (error) throw error
  }
}

/** Fail closed when the independently deployed OAuth service is still legacy. */
export async function assertBffReady () {
  let response
  try {
    response = await window.fetch(bffUrl('/capabilities'), {
      headers: { Accept: 'application/json' },
      redirect: 'error'
    })
  } catch (_error) {
    throw uiError('GitHub connection service is unavailable. Check your connection and try again.')
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw githubResponseError(response.status, payload, response.headers) || uiError('GitHub connection service is unavailable. Check your connection and try again.')
  }
  const capabilities = await response.json().catch(() => null)
  const validProvider = capabilities && ['oauth_app', 'github_app'].includes(capabilities.authProvider)
  const validGithubApp = capabilities && capabilities.authProvider === 'github_app'
    ? capabilities.repositoryInstallationRequired === true && /^[A-Za-z0-9-]{1,100}$/.test(String(capabilities.githubAppSlug || ''))
    : capabilities && capabilities.repositoryInstallationRequired === false
  if (!capabilities || capabilities.authMode !== 'bff-v1' || capabilities.githubTokenInBrowser !== false || !validProvider || !validGithubApp) {
    throw uiError('GitHub connection is temporarily unavailable while its secure backend is being upgraded.')
  }
  return capabilities
}

/**
 * Read the current user's verified GitHub App installations. During the staged
 * OAuth App cutover the BFF returns required=false, so existing deployments do
 * not gain a repository-installation requirement prematurely.
 */
export async function getGithubInstallations () {
  if (!githubAuth.getSession()) return null
  const response = await request('/installations', { method: 'GET' })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    const failure = githubResponseError(response.status, payload, response.headers)
    if (failure) {
      // Preserve why the session disappeared, without retaining its handle.
      // A late401 for a disconnected/replaced account must stay silent.
      failure.sessionInvalidated = invalidatedResponses.has(response)
      throw failure
    }
    const error = uiError(payload.error === 'authorization_revoked'
      ? 'GitHub authorization was revoked. Connect GitHub again.'
      : 'GitHub App installation status is temporarily unavailable.')
    error.status = response.status
    error.code = payload.error || 'installation_status_unavailable'
    throw error
  }
  return response.json()
}

/** Verify access to one exact repository without exposing a general API proxy. */
export async function getGithubRepositoryAccess (owner, repo) {
  if (!githubAuth.getSession()) throw uiError('Connect GitHub first.')
  const validPart = (value) => /^[A-Za-z0-9_.-]{1,100}$/.test(String(value || ''))
  if (!validPart(owner) || !validPart(repo)) throw uiError('Invalid GitHub repository.')
  const path = '/repository-access?' + new URLSearchParams({ owner: String(owner), repo: String(repo) }).toString()
  const response = await request(path, { method: 'GET' })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    const failure = githubResponseError(response.status, payload, response.headers)
    if (failure) throw failure
    const error = uiError(payload.error === 'authorization_revoked'
      ? 'GitHub authorization was revoked. Connect GitHub again.'
      : 'GitHub repository access could not be verified.')
    error.status = response.status
    error.code = payload.error || 'repository_access_unavailable'
    throw error
  }
  return payload
}

/** Open GitHub's pinned installation page without granting it opener access. */
export function openGithubAppInstallation (installUrl) {
  const target = new URL(String(installUrl || ''))
  if (target.protocol !== 'https:' || target.hostname !== 'github.com' || !/^\/apps\/[A-Za-z0-9-]+\/installations\/new$/.test(target.pathname)) {
    throw uiError('GitHub App installation URL is unavailable.')
  }
  window.open(target.toString(), '_blank', 'noopener,noreferrer')
}

/** Route an allow-listed GitHub REST path through the BFF. */
export function githubRequest (path, options = {}) {
  if (!githubAuth.getSession()) return Promise.reject(uiError('Connect GitHub first.'))
  const normalized = String(path || '')
  if (!normalized.startsWith('/')) return Promise.reject(uiError('Invalid GitHub API path.'))
  return request('/api' + normalized, options)
}

/** Convert GitHub App repository denials into an actionable product error. */
export async function githubRepositoryRequest (path, options = {}) {
  const { refProbe, ...requestOptions } = options
  const response = await githubRequest(path, requestOptions)
  if (response.status !== 403 && response.status !== 404) return response

  const failure = githubResponseError(response.status, await response.clone().json().catch(() => null), response.headers)
  if (failure) throw failure
  // A missing candidate ref is expected during longest-ref resolution. The
  // final file GET still performs full repository diagnosis if necessary.
  if (refProbe === true && response.status === 404 && String(options.method || 'GET').toUpperCase() === 'GET' && /^\/repos\/[^/]+\/[^/]+\/contents(?:\/[^?]+)?\?ref=/.test(path)) return response
  const match = String(path || '').match(/^\/repos\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\//)
  if (!match) return response
  if (String(options.method || 'GET').toUpperCase() !== 'GET') {
    const error = uiError('GitHub could not write to {repository}. Check your account write permission, App repository selection and branch rules before retrying.', { repository: match[1] + '/' + match[2] })
    error.status = response.status
    error.code = 'repository_write_denied'
    throw error
  }
  // A public repository is readable without an App installation. A missing
  // file/ref therefore says nothing about installation permissions. Probe the
  // default-branch contents using the same allow-listed, read-only endpoint.
  if (response.status === 404 && String(options.method || 'GET').toUpperCase() === 'GET' && /\/contents(?:\/|\?|$)/.test(path)) {
    let root
    try { root = await githubRequest(`/repos/${match[1]}/${match[2]}/contents`, { method: 'GET' }) } catch (_error) { return response }
    if (root.status === 401) return root
    if (root.ok) {
      const error = uiError('GitHub file or branch not found. Check the file URL and branch, then try again.')
      error.code = 'file_not_found'
      error.status = 404
      throw error
    }
    if (root.status !== 403 && root.status !== 404) return root
  }
  const access = await getGithubRepositoryAccess(match[1], match[2])
  if (!access || !access.required || access.accessible) return response
  const error = uiError('This repository is unavailable to the current GitHub connection. Check your account permission and App repository selection, or ask the repository owner for access.')
  error.code = access.installed ? 'repository_not_selected' : 'installation_required'
  error.status = response.status
  // A foreign repository owner must grant access. Do not send a collaborator
  // to manage their own App installation as if it could fix another owner's.
  error.canManageRepositoryAccess = String(githubAuth.getLogin() || '').toLowerCase() === match[1].toLowerCase()
  error.installUrl = error.canManageRepositoryAccess ? access.installUrl || '' : ''
  throw error
}

/** Validate and hydrate the current BFF session. */
export async function validateSession () {
  const session = githubAuth.getSession()
  if (!session) return null
  const response = await request('/session', { method: 'GET' })
  if (githubAuth.getSession() !== session) return null
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    const failure = githubResponseError(response.status, payload, response.headers)
    if (failure) throw failure
    return null
  }
  const state = await response.json()
  if (githubAuth.getSession() !== session) return null
  githubAuth.setLogin(state.login || '')
  return state
}

/** Revoke a BFF session. The caller clears local state even when this fails. */
export function revokeSession (session) {
  const handle = String(session || '').trim()
  if (!handle) return Promise.resolve()
  return request('/session', { method: 'DELETE', session: handle }).then(() => undefined)
}
