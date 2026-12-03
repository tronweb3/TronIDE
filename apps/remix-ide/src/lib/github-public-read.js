/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const { uiError } = require('../../../../libs/remix-ui/i18n/messages')

// One clone/fetch/pull owns this adapter. Retry only discovery, before Git can
// receive objects or mutate local refs. Never replay a push or an upload POST.
function withGithubPublicRead (http, auth, validateSession) {
  const operationSession = auth.getSession()
  let expiredSession = ''
  const assertSession = () => {
    const current = auth.getSession()
    if (current !== operationSession && !(expiredSession === operationSession && !current)) throw uiError('GitHub connection changed. Try again with the current account.')
  }
  const anonymous = options => ({ ...options, headers: Object.fromEntries(Object.entries(options.headers || {}).filter(([key]) => key.toLowerCase() !== 'x-tronide-session')) })
  return {
    ...http,
    async request (options) {
      assertSession()
      const session = Object.entries(options.headers || {}).find(([key]) => key.toLowerCase() === 'x-tronide-session')?.[1] || ''
      // isomorphic-git also supports our default same-origin BFF proxy path.
      // Resolve only for classification; never replace the transport URL or
      // turn this synthetic base into a request destination.
      const url = new URL(options.url, 'https://tronide.invalid')
      const discovery = options.method === 'GET' && url.pathname.endsWith('/info/refs') && url.searchParams.get('service') === 'git-upload-pack'
      const objectRead = options.method === 'POST' && url.pathname.endsWith('/git-upload-pack')
      if (expiredSession && session === expiredSession && (discovery || objectRead)) {
        if (auth.getSession()) throw uiError('GitHub connection changed. Try again with the current account.')
        return http.request(anonymous(options))
      }
      const response = await http.request(options)
      assertSession()
      if (!discovery || !session || response.statusCode !== 401) return response
      try { await validateSession() } catch (error) {
        if (error?.code !== 'invalid_session') throw error
      }
      // The authenticated REST check, not a Git repository denial, proves the
      // handle expired. A concurrent reconnect must never be cleared/reused.
      if (auth.getSession()) {
        assertSession()
        return response
      }
      expiredSession = session
      const iterator = response.body?.[Symbol.asyncIterator]?.()
      if (iterator?.return) await iterator.return()
      const retried = await http.request(anonymous(options))
      assertSession()
      if (retried.statusCode === 401) throw uiError('GitHub session has expired or was revoked. Connect GitHub again from the Home tab, then try again.')
      return retried
    }
  }
}
module.exports = { withGithubPublicRead }
