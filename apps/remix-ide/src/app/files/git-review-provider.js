/* Copyright © 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
const { normalizeGithubRemoteUrl } = require('../../lib/git-url-security')

// Update only local configuration. Discard old remote-tracking refs so a
// newly selected repository never inherits the previous repository's tips.
export async function updateRemote (git, cmd) {
  const token = this._beginGitMutation('editing the remote')
  try {
    const { config, gitCmd } = await this._mutationContext(cmd, ['name', 'url', 'remove'])
    const remote = gitCmd.name
    if (typeof remote !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) throw new Error('Invalid remote name.')
    const url = gitCmd.remove === true ? null : normalizeGithubRemoteUrl(gitCmd.url)
    const remotes = await git.listRemotes(config)
    if (!remotes.some(entry => entry.remote === remote)) throw new Error('Remote is no longer configured. Refresh Git and try again.')
    if (url && remotes.find(entry => entry.remote === remote).url === url) return
    for (const ref of await git.listBranches({ ...config, remote })) {
      await git.deleteRef({ ...config, ref: `refs/remotes/${remote}/${ref}` })
    }
    for (const branch of await git.listBranches(config)) {
      if (await git.getConfig({ ...config, path: `branch.${branch}.remote` }) === remote) {
        await git.setConfig({ ...config, path: `branch.${branch}.remote`, value: undefined })
        await git.setConfig({ ...config, path: `branch.${branch}.merge`, value: undefined })
      }
    }
    if (url) await git.addRemote({ ...config, remote, url, force: true })
    else await git.deleteRemote({ ...config, remote })
    this._emitGitChanged('updateRemote')
  } finally {
    await this._endGitMutation(token)
  }
}

export async function fileDiff (git, cmd) {
  const { config, gitCmd } = await this._mutationContext(cmd, ['filepath', 'staged', 'oid'])
  const historical = gitCmd.oid !== undefined
  if (!gitCmd.filepath || (!historical && typeof gitCmd.staged !== 'boolean')) throw new Error('Choose a file and a diff side.')
  let rootCommit = false
  let trees
  if (historical) {
    if (typeof gitCmd.oid !== 'string' || !/^[0-9a-f]{40}$/.test(gitCmd.oid)) throw new Error('Invalid commit ID.')
    const { commit } = await git.readCommit({ ...config, oid: gitCmd.oid })
    const parent = commit.parent[0]
    if (parent) {
      try { await git.readCommit({ ...config, oid: parent }) } catch (error) {
        if (error.code !== 'NotFoundError') throw error
        return { unsupported: true, parentUnavailable: true }
      }
    }
    rootCommit = !parent
    trees = [...(parent ? [git.TREE({ ref: parent })] : []), git.TREE({ ref: gitCmd.oid })]
  } else {
    trees = gitCmd.staged ? [git.TREE({ ref: 'HEAD' }), git.STAGE()] : [git.STAGE(), git.WORKDIR()]
  }
  let result = { before: '', after: '', unsupported: false }
  await git.walk({
    ...config,
    trees,
    map: async (filepath, entries) => {
      if (filepath === '.' || gitCmd.filepath.startsWith(filepath + '/')) return
      if (filepath !== gitCmd.filepath) return null
      const text = []
      for (const [index, entry] of (rootCommit ? [null, ...entries] : entries).entries()) {
        const type = entry && await entry.type()
        if (!type) { text.push(''); continue }
        // Never follow a worktree symlink outside the workspace for a preview.
        if (type !== 'blob' || await entry.mode() === 0o120000) { result.unsupported = true; return null }
        const bytes = !historical && !gitCmd.staged && index === 1
          ? await entry.content()
          : (await git.readBlob({ ...config, oid: await entry.oid() })).blob
        if (!bytes || bytes.length > 256 * 1024 || bytes.includes(0)) { result.unsupported = true; return null }
        try { text.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch (error) { result.unsupported = true; return null }
      }
      result = { before: text[0], after: text[1], unsupported: false }
      return null
    }
  })
  return result
}

export async function commitDetails (git, cmd) {
  const { config, gitCmd } = await this._mutationContext(cmd, ['oid'])
  if (typeof gitCmd.oid !== 'string' || !/^[0-9a-f]{40}$/.test(gitCmd.oid)) throw new Error('Invalid commit ID.')
  const { commit } = await git.readCommit({ ...config, oid: gitCmd.oid })
  // A merge is shown relative to its first parent, explicitly labelled in UI.
  const parent = commit.parent[0]
  if (parent) {
    try { await git.readCommit({ ...config, oid: parent }) } catch (error) {
      if (error.code !== 'NotFoundError') throw error
      return { oid: gitCmd.oid, commit, files: [], parentUnavailable: true }
    }
  }
  const trees = [git.TREE({ ref: gitCmd.oid })]
  if (parent) trees.push(git.TREE({ ref: parent }))
  const files = []
  let limited = false
  await git.walk({
    ...config,
    trees,
    map: async (filepath, [after, before]) => {
      if (filepath === '.') return
      const afterType = after && await after.type()
      const beforeType = before && await before.type()
      if (afterType === 'tree' || beforeType === 'tree') return
      const [a, b] = await Promise.all([afterType && after.oid(), beforeType && before.oid()])
      const changedMode = afterType && beforeType && await after.mode() !== await before.mode()
      if (a === b && !changedMode) return
      if (files.length >= 500) { limited = true; return null }
      files.push({ filepath, code: !b ? 'A' : !a ? 'D' : 'M' })
    }
  })
  return { oid: gitCmd.oid, commit, files: files.sort((a, b) => a.filepath.localeCompare(b.filepath)), limited }
}
