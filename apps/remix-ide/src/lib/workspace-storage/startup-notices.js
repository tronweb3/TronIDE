'use strict'
const { showMigrationNameNotice } = require('./migration-notice')
const { showLegacyRecoveryNotice } = require('./legacy-recovery-notice')
const { showArchivedRecoveryNotice } = require('./archived-recovery-notice')
async function showStartupNotices (document, i18n, service, reload) {
  showMigrationNameNotice(document, i18n, service.renamedPaths)
  await showArchivedRecoveryNotice(document, i18n, service.legacyRecovery)
  await showLegacyRecoveryNotice(document, i18n, service.legacyRecovery, reload)
}
module.exports = { showStartupNotices }
