#!/usr/bin/env node
/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const acorn = require('acorn')

// Read only static release data. Never execute the renderer or configuration.
function readReleaseNotes (source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
  const declaration = ast.body.flatMap(node => node.type === 'VariableDeclaration' ? node.declarations : []).find(node => node.id.name === 'RELEASES')
  function literal (node) {
    if (node?.type === 'Literal') return node.value
    if (node?.type === 'ArrayExpression') return node.elements.map(literal)
    if (node?.type === 'ObjectExpression') {
      return Object.fromEntries(node.properties.map(property => {
        if (property.type !== 'Property' || property.computed || property.method || property.kind !== 'init') throw new Error('Release notes must be literal data.')
        return [property.key.name ?? property.key.value, literal(property.value)]
      }))
    }
    throw new Error('Release notes must be literal data.')
  }
  const releases = literal(declaration?.init)
  if (!Array.isArray(releases)) throw new Error('Release notes must be a literal array.')
  return releases
}
function validatePublication ({ domain, bff, version, releases, locales }) {
  if (domain === '') return { ok: true, mode: 'preview', errors: [] }
  const errors = []
  if (typeof domain !== 'string' || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain)) errors.push('Explicit publication domain is invalid.')
  const current = releases?.[0]
  if (!current || current.tag !== 'Current' || releases.filter(entry => entry.tag === 'Current').length !== 1) errors.push('Exactly one newest Current release is required.')
  if (current?.version !== version) errors.push('Current release version must match package.json.')
  const date = current?.date
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) errors.push('Current release date must be a confirmed ISO calendar date, not Unreleased.')
  const unreleased = /unreleased|待发布|未发布|待發布|未發布|待發佈|未發佈/i
  for (const locale of ['en', 'zh-CN', 'zh-TW']) {
    const summary = locale === 'en' ? current?.summary : locales?.[locale]?.[current?.summary]
    if (typeof summary !== 'string' || !summary.trim() || unreleased.test(summary)) errors.push('Current ' + locale + ' summary must be translated and must not describe an unreleased publication.')
  }
  try {
    const url = new URL(bff)
    const host = url.hostname.replace(/\.$/, '')
    const loopback = host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/i.test(host)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || loopback || ['testapi.tronide.allsandlab.com', 'tronide-gh-oauth.redchar1992.deno.net'].includes(host)) throw new Error('Not a production endpoint')
  } catch (_) { errors.push('BFF must be an explicit HTTPS production endpoint, without credentials/query/fragment; staging, personal legacy and loopback endpoints are not allowed.') }
  return { ok: errors.length === 0, mode: 'formal', errors }
}
if (require.main === module) {
  try {
    const root = path.resolve(__dirname, '..')
    const dir = path.join(root, 'apps/remix-ide/src/app/ui/release-notes')
    const result = validatePublication({ domain: process.env.CUSTOM_DOMAIN, bff: process.env.TRONIDE_GITHUB_BFF_ORIGIN, version: require(path.join(root, 'package.json')).version, releases: readReleaseNotes(fs.readFileSync(path.join(dir, 'release-notes.js'), 'utf8')), locales: Object.fromEntries(['zh-CN', 'zh-TW'].map(locale => [locale, JSON.parse(fs.readFileSync(path.join(dir, 'locales', locale + '.json'), 'utf8'))])) })
    for (const error of result.errors) process.stderr.write('Publication blocked: ' + error + '\n')
    if (!result.ok) process.exitCode = 1
    else process.stdout.write('Publication metadata guard passed (' + result.mode + '). This does not verify production BFF ownership, App, CORS or host configuration.\n')
  } catch (_) { process.stderr.write('Publication blocked: release metadata could not be validated.\n'); process.exitCode = 1 }
}
module.exports = { readReleaseNotes, validatePublication }
