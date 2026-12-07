/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'

const { helpTooltip } = require('../../../../../../libs/remix-ui/helper-tooltip')

module.exports = function renderGithubSafetyHint () {
  return helpTooltip('Before authorizing, confirm your GitHub account and grant access only to the repositories you need. Disconnect after using a shared device. If the device is untrusted, revoke access in GitHub settings.', {
    label: 'GitHub connection safety',
    dataId: 'landingGithubSafetyHint'
  })
}
