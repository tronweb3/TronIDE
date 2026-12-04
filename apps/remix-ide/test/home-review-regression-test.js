/*
 * Regression checks for the Home and top-header review fixes.
 */

'use strict'

var fs = require('fs')
var path = require('path')
var test = require('tape')

function readSource (relativePath) {
  return fs.readFileSync(path.join(__dirname, '..', 'src', relativePath), 'utf8')
}

test('Home workspace exports stay scoped and fail closed', function (t) {
  const landingSource = readSource('app/ui/landing-page/landing-page.js')
  const downloadSource = landingSource.slice(landingSource.indexOf('const downloadFiles'), landingSource.indexOf('const uploadFile'))
  const headerSource = readSource('../../../libs/remix-ui/top-header/src/lib/top-header.js')

  const backupSource = readSource('lib/workspace-backup.js')
  t.ok(/await fileManager\.exportWorkspaceBackup\(\)/.test(downloadSource), 'Home delegates to the guarded native snapshot exporter')
  t.ok(/provider !== host\._deps\.workspaceExplorer/.test(backupSource) && /populateWorkspaceBackup\(zip, provider, workspace/.test(backupSource), 'the shared exporter walks only the captured browser workspace provider')
  t.notOk(/fileProviders\.browser\.copyFolderToJson/.test(downloadSource), 'Home export does not walk the browser root')
  t.ok(/fileManager\.mode === 'localhost'/.test(downloadSource), 'Home export rejects localhost mode')
  t.ok(/Backups are available only for an active browser workspace/.test(downloadSource), 'Home export gives a clear unavailable-workspace message')
  t.ok(/plugin\.call\('fileManager', 'exportWorkspaceBackup'\)/.test(headerSource), 'Header uses the same permission-checked snapshot exporter')
  t.notOk(/browserProvider\.copyFolderToJson/.test(headerSource), 'Header backup does not walk the browser root')
  t.ok(/activeWorkspace !== currentWorkspace/.test(headerSource), 'Header backup rejects stale workspace state')
  t.end()
})

test('Home GitHub flows bind the file and safely replace BFF sessions', function (t) {
  const source = readSource('app/ui/landing-page/landing-page.js')
  const commitSource = source.slice(source.indexOf('const commitCurrentFileToGithub'), source.indexOf('const readWorkspaceDirectory'))

  t.ok((commitSource.match(/captureWorkspaceMutationContext\(currentFile\)/g) || []).length >= 2, 'commit captures and rechecks the workspace context')
  t.ok(/selectedFile !== currentFile/.test(commitSource), 'commit rejects a changed editor selection')
  t.ok(/getOpenedFiles\(\)/.test(commitSource), 'commit rejects a closed file before reading it')
  t.ok(/const previousSession = githubAuth\.getSession\(\)/.test(source), 'OAuth snapshots the current BFF session before reconnecting')
  t.ok(/previousSession && previousSession !== session[\s\S]*revokeGithubSession\(previousSession\)/.test(source), 'a successful reconnect revokes the replaced BFF session')
  t.ok(/failedReplacement && failedReplacement === replacementSession\)\s*\{\s*githubAuth\.clearSession\(\)\s*revokeGithubSession\(failedReplacement\)/.test(source), 'a failed replacement clears and revokes only the session this operation owns')
  t.ok(/githubAuth\.getSession\(\) !== previousSession\)\s*\{\s*revokeGithubSession\(session\)\s*return\s*}\s*githubOAuthConnecting = true\s*githubAuth\.setSession/.test(source), 'a superseded callback is revoked before it can become the current session')
  t.ok(/if \(repositoryInstallationRequired\)\s*\{\s*try\s*\{\s*installation = await getGithubInstallations\(\)[\s\S]*if \(githubAuth\.getSession\(\) !== session\) return\s*githubSessionState\.installation = installation/.test(source), 'late installation data is committed only while the replacement session is still current')
  t.ok(/if \(previousSession\)\s*\{?\s*githubAuth\.setSession\(previousSession, previousLogin\)/.test(source), 'a failed reconnect preserves the still-valid previous session')
  t.notOk(/tokenSaved|clearGithubToken|getToken\(\)|setToken\(/.test(source), 'Home no longer manages GitHub tokens in the browser')
  t.end()
})

test('Home and header asynchronous UI work is teardown-safe', function (t) {
  const landingSource = readSource('app/ui/landing-page/landing-page.js')
  const headerSource = readSource('../../../libs/remix-ui/top-header/src/lib/top-header.js')

  t.ok(/this\._onGithubConnectionChanged/.test(landingSource), 'Home stores its GitHub connection listener')
  t.ok(/removeEventListener\('tronideGithubConnectionChanged', this\._onGithubConnectionChanged\)/.test(landingSource), 'Home removes the GitHub connection listener')
  t.ok(/this\._autoMigrateHandler/.test(landingSource), 'Home stores its migration listener')
  t.ok(/removeListener\('activate', this\._autoMigrateHandler\)/.test(landingSource), 'Home removes the migration listener')
  t.ok(/if \(!this\._landingActive\) return[\s\S]*for \(let i = 0; i < 25; i\+\+\)[\s\S]*if \(!this\._landingActive\) return/.test(landingSource), 'workspace creation aborts after Home deactivation')
  t.notOk(/homeNavigationTimersRef|scheduleHomeNavigation/.test(headerSource), 'header OAuth no longer schedules delayed navigation')
  t.ok(/onDeactivation \(\) \{\s*this\._connectGithubOAuth = null/.test(landingSource), 'deactivated Home drops its shared OAuth action')
  t.ok(/removeListener\('aiPluginClosed', onAiPluginClosed\)/.test(headerSource), 'header removes the AI close listener')
  t.end()
})

test('Home controls expose keyboard activation and Solidity failures stay failed', function (t) {
  const landingSource = readSource('app/ui/landing-page/landing-page.js')
  const headerSource = readSource('../../../libs/remix-ui/top-header/src/lib/top-header.js')

  t.ok(/<button type="button" class=\$\{css\.loadChip\} data-i18n-aria-label=\$\{actionLabel\} aria-label=\$\{actionLabel\}/.test(landingSource), 'plugin cards expose a dedicated keyboard-focusable Open control')
  t.ok(/event\.key !== 'Enter' && event\.key !== ' '/.test(landingSource), 'Home custom controls handle Enter and Space')
  t.ok(/landingExploreAllPluginsButton[\s\S]*onkeydown=/.test(landingSource), 'Explore all plugins handles keyboard events')
  t.ok(/tooltip\(homeActionErrorMessage\(error\)\)\n\s*return\n\s*}\n\s*this\.verticalIcons\.select\('solidity'\)/.test(landingSource), 'Solidity activation does not claim success after reporting failure')
  t.ok(/className='homeIcon' role='button' tabIndex=\{0\}/.test(headerSource), 'Header Home icon is keyboard accessible')
  t.ok(/role='button' tabIndex=\{0\} aria-label='Show TRON IDE AI Assistant'/.test(headerSource), 'AI show control is keyboard accessible')
  t.end()
})
