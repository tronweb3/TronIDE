// Browser-only fixture; never imported by a shipped entry point.
module.exports = {
  ...require('../../../../libs/remix-ui/i18n'),
  ...require('../../../../libs/remix-ui/i18n/dom'),
  modal: require('../../../remix-ide/src/app/ui/modaldialog')
}
