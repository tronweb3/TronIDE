'use strict'

const test = require('tape')
const { normalizeGithubRemoteUrl, redactRemoteUrl } = require('../src/lib/git-url-security')

test('Git remote URL policy accepts canonical GitHub HTTPS repositories only', function (t) {
  t.equal(normalizeGithubRemoteUrl(' https://github.com/tronprotocol/tronide.git/ '), 'https://github.com/tronprotocol/tronide.git', 'trailing slash is normalized')
  t.equal(normalizeGithubRemoteUrl('https://github.com/owner/repo'), 'https://github.com/owner/repo', 'a repository without .git is accepted')
  ;[
    'http://github.com/owner/repo',
    'https://evil.example/owner/repo',
    'https://github.com/owner/repo?token=secret',
    'https://user:secret@github.com/owner/repo',
    'https://github.com/owner/repo/../../other',
    'git@github.com:owner/repo.git',
    'https://github.com/owner'
  ].forEach(function (url) {
    t.throws(function () { normalizeGithubRemoteUrl(url) }, /GitHub|https|repository/i, url + ' is rejected')
  })
  t.equal(redactRemoteUrl('https://user:secret@github.com/owner/repo.git'), 'https://github.com/owner/repo.git', 'display URL strips credentials')
  t.equal(redactRemoteUrl('https://github.com/owner/repo.git?token=secret#credentials'), 'https://github.com/owner/repo.git', 'display URL strips legacy query and hash credentials')
  t.equal(redactRemoteUrl('git@github.com:owner/repo.git?token=secret#credentials'), 'github.com:owner/repo.git', 'opaque SSH remotes also strip query and hash credentials')
  t.end()
})

test('owned URL validation localizes for the UI while service errors stay English', function (t) {
  const { createI18n } = require('../../../libs/remix-ui/i18n')
  const { uiErrorMessage } = require('../../../libs/remix-ui/i18n/messages')
  const i18n = createI18n()
  for (const value of ['', 'bad-url', 'http://github.com/owner/repo', 'https://github.com/owner']) {
    try { normalizeGithubRemoteUrl(value); t.fail('invalid URL must be rejected') } catch (error) {
      const english = error.message
      for (const locale of ['zh-CN', 'zh-TW']) {
        i18n.setLocale(locale)
        t.notEqual(i18n.t(uiErrorMessage(error)), english, locale + ' owns translated UI feedback')
        t.equal(error.message, english, 'service error is not rewritten')
      }
    }
  }
  const upstream = new Error('Remote diagnostic stays unchanged')
  t.equal(i18n.t(uiErrorMessage(upstream)), upstream.message, 'never translate unowned diagnostics')
  t.end()
})
