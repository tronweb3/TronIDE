/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')
const { normalizeGithubRemoteUrl } = require('./git-url-security')
const { withGithubPublicRead } = require('./github-public-read')

// These diagnostics are needed only by remote Git operations. Receive the
// current session store and BFF client, never a captured credential value.
function createGithubGitAccess (githubAuth, getGithubRepositoryAccess) {
  function githubOwnerRepo (url) {
    try {
      const target = new URL(normalizeGithubRemoteUrl(url))
      const match = target.pathname.match(/^\/([^/]+)\/([^/]+?)(?:\.git)?$/)
      return match ? { owner: match[1], repo: match[2] } : null
    } catch (error) {
      return null
    }
  }

  async function githubRepositoryAccessHint (url) {
    try {
      const target = githubOwnerRepo(url)
      if (!target) return ''
      const status = await getGithubRepositoryAccess(target.owner, target.repo)
      if (!status || !status.required || status.accessible) return ''
      return ' This repository is unavailable to the current GitHub connection. Check your account permission and App repository selection, or ask the repository owner for access.'
    } catch (error) {
      if (error && error.code === 'github_control_overloaded') throw error
      // request() clears only the session rejected by this REST response. If a
      // reconnect replaced it while the lookup was pending, keep the original
      // Git error instead of declaring the newer connection expired.
      if (error && error.status === 401 && !githubAuth.getSession()) {
        throw uiError('GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.')
      }
      console.debug('[dGitProvider] GitHub App installation lookup failed', error)
      return ''
    }
  }

  async function withGithubRepositoryAccessHint (error, url, write = false) {
    const detail = String((error && error.message) || error || 'GitHub request failed.')
    if (!/401|403|404|Unauthorized|Forbidden|Not Found|authentication/i.test(detail)) return error
    const hint = await githubRepositoryAccessHint(url)
    if (write && (hint || /403|404/.test(detail))) {
      const target = githubOwnerRepo(url)
      return uiError('GitHub could not write to {repository}. Check your account write permission, App repository selection and branch rules before retrying.', { repository: target ? target.owner + '/' + target.repo : 'repository' })
    }
    return hint ? uiError(hint.trim()) : error
  }

  return { withGithubPublicRead, withGithubRepositoryAccessHint }
}
module.exports = { createGithubGitAccess }
