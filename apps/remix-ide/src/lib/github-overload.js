/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const { uiError } = require('../../../../libs/remix-ui/i18n/messages')

function retryAfterSeconds (headers) {
  const raw = headers && (typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'])
  const value = String(raw || '').trim()
  const seconds = /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(seconds) ? seconds : 1
}

// Match the backend's exact contract, not an HTTP-error message containing 503.
// Never attach request headers, sessions, upstream bodies or remote URLs.
function githubOverloadError (status, payload, headers, plane = 'control') {
  const code = plane === 'git' ? 'github_git_overloaded' : 'github_control_overloaded'
  if (status !== 503 || !payload || payload.error !== code) return null
  const seconds = retryAfterSeconds(headers)
  const error = uiError(plane === 'git'
    ? (seconds === 1 ? 'GitHub Git service is temporarily busy. Wait at least {seconds} second, then check the remote status before retrying.' : 'GitHub Git service is temporarily busy. Wait at least {seconds} seconds, then check the remote status before retrying.')
    : (seconds === 1 ? 'GitHub service is temporarily busy. Wait at least {seconds} second before retrying.' : 'GitHub service is temporarily busy. Wait at least {seconds} seconds before retrying.'), { seconds })
  error.code = code
  error.status = status
  error.retryAfterSeconds = seconds
  return error
}

// Authored feedback for known HTTP outcomes; provider messages remain untrusted.
// This does not add retries, especially not for writes or rate limits.
function githubResponseError (status, payload, headers) {
  const overloaded = githubOverloadError(status, payload, headers)
  if (overloaded) return overloaded
  let message
  if (status === 401) message = 'GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.'
  else if (status === 413) {
    message = payload && payload.error === 'request_body_too_complex'
      ? 'This GitHub request is too complex. Publish fewer files at a time, or use the Git panel to push the repository.'
      : 'This GitHub request exceeds the 5 MiB limit (including JSON and Base64 encoding). Use a smaller file or fewer files, or use the Git panel to push the repository.'
  } else if (status === 429) message = retryAfterSeconds(headers) === 1 ? 'GitHub request limit reached. Wait at least {seconds} second before retrying.' : 'GitHub request limit reached. Wait at least {seconds} seconds before retrying.'
  else if (status === 403 && payload && payload.error === 'github_api_operation_not_allowed') message = 'This GitHub file operation is not supported by the connection service. Use the Git panel to clone or push the repository.'
  if (!message) return null
  const error = uiError(message, { seconds: retryAfterSeconds(headers) })
  error.status = status
  error.code = status === 413 ? (payload && payload.error === 'request_body_too_complex' ? 'request_body_too_complex' : 'request_body_too_large') : status === 401 ? 'invalid_session' : status === 429 ? 'rate_limited' : 'github_api_operation_not_allowed'
  return error
}

// Keep only a short plain-text provider diagnostic. Never retain the response
// object: upstream errors can echo authorization headers or credential URLs.
function githubGistResponseError (status, payload, headers) {
  const known = githubResponseError(status, payload, headers)
  if (known) return known
  const detail = (typeof payload?.message === 'string' ? payload.message : '')
    .slice(0, 4096)
    // eslint-disable-next-line no-control-regex -- Strip provider-supplied control characters.
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\b(?:Bearer|token)\s+[^\s,;]+/gi, '[redacted]')
    .replace(/\b(?:X-TronIDE-Session|Authorization|access_token|api[_-]?key|password|secret|token)["']?\s*[=:]\s*["']?[^"'\s,;}]+/gi, '[redacted]')
    .replace(/\b(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]+/g, '[redacted]')
    .replace(/https?:\/\/[^\s]+/gi, '[URL omitted]')
    .trim().slice(0, 512)
  const message = status === 404
    ? 'Gist not found. It may be deleted or inaccessible to your GitHub account.'
    : status === 403 && detail === 'Resource not accessible by integration'
      ? "GitHub denied access to this gist. Check the TronIDE GitHub App's Gists permission, then reconnect GitHub from Home and try again."
      : detail ? 'GitHub gist request failed ({status}): {detail}' : 'GitHub gist request failed ({status}).'
  const error = uiError(message, { status, detail })
  error.status = status
  error.code = 'github_gist_request_failed'
  return error
}

function githubGitSizeError (status, payload) {
  if (status !== 413 || payload?.error !== 'request_body_too_large') return null
  // The Git channel is independently configurable (64 MiB default in the BFF),
  // not the 5 MiB API limit. Do not claim an unverified deployment setting.
  const error = uiError('Git upload exceeds the connection service size limit. Reduce the upload size or push with a local Git client. Your local commits are unchanged.')
  error.status = status
  error.code = 'github_git_request_too_large'
  return error
}

// The API plane is limited to 5 MiB by BFF_MAX_API_BODY_BYTES. Measure the
// serialized body, not source characters (UTF-8, JSON escaping and Base64 grow it).
// The Git transport has a separate, larger limit and must not use this guard.
function assertGithubRequestBody (body) {
  if (typeof body === 'string' && new TextEncoder().encode(body).byteLength > 5 * 1024 * 1024) {
    throw githubResponseError(413, { error: 'request_body_too_large' })
  }
}

// isomorphic-git 1.42 drops response headers (and the POST error body) when it
// creates HttpError. Recognize small JSON refusals before that conversion.
// All successful streams and non-JSON responses pass through untouched; a
// nonmatching JSON response replays the inspected prefix before its remainder.
function withGithubGitOverload (http) {
  return {
    ...http,
    async request (options) {
      const response = await http.request(options)
      const contentType = String((response.headers && response.headers['content-type']) || '')
      if (![413, 429, 503].includes(response.statusCode) || !/application\/json/i.test(contentType) || !response.body) return response
      const body = response.body
      const iterator = body[Symbol.asyncIterator] ? body[Symbol.asyncIterator]() : body[Symbol.iterator]()
      const chunks = []
      let size = 0
      let done = false
      while (size <= 8192) {
        const part = await iterator.next()
        if (part.done) { done = true; break }
        chunks.push(part.value)
        size += part.value.byteLength
      }
      let payload
      if (done && size <= 8192) {
        const bytes = new Uint8Array(size)
        let offset = 0
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
        try { payload = JSON.parse(new TextDecoder().decode(bytes)) } catch (_) { /* Preserve the original HTTP error. */ }
      }
      const error = response.statusCode === 429
        ? githubResponseError(response.statusCode, payload, response.headers)
        : githubGitSizeError(response.statusCode, payload) || githubOverloadError(response.statusCode, payload, response.headers, 'git')
      if (error) throw error
      response.body = (async function * () {
        try {
          yield * chunks
          while (!done) {
            const part = await iterator.next()
            if (part.done) { done = true; break }
            yield part.value
          }
        } finally {
          if (!done && iterator.return) await iterator.return()
        }
      })()
      return response
    }
  }
}

module.exports = { assertGithubRequestBody, retryAfterSeconds, githubOverloadError, githubResponseError, githubGistResponseError, withGithubGitOverload }
