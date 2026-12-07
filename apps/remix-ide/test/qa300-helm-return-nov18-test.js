/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./fixtures/qa-credential-modules.cjs')
const { assertPublicAIFile } = load('libs/remix-code-reader/src/services/aiFilePrivacy.js')
const { exportWorkspaceSource } = load('apps/remix-ide/src/app/files/workspace-source-export.js')
const path = 'chart/templates/deployment.yaml'
const marker = 'QaLiteral2026'
const entry = value => '  - name: DB_PASSWORD\n    value: ' + value
const secret = '    valueFrom:\n      secretKeyRef:\n        name: db-secret\n        key: password'
const cond = (yes, no, tail = '') => '  - name: DB_PASSWORD\n    {{- if .Values.existingSecret }}\n' + yes + '\n    {{- else }}\n' + no + '\n    {{- end }}' + tail
async function policy (lines, decision, outer = true, prefix = '') {
  const content = 'apiVersion: v1\n' + prefix + (outer ? '{{- if .Values.enabled }}\n' : '') + 'env:\n' + lines + (outer ? '\n{{- end }}' : '') + '\n'
  if (decision === 'block') assert.throws(() => assertPublicAIFile(path, content), /Credential and wallet/)
  else assert.equal(assertPublicAIFile(path, content), decision === 'review')
  const files = { [path]: content, 'Public.sol': 'contract Public {}' }
  const result = await exportWorkspaceSource.call({
    _workspaceBundleName: () => 'qa300',
    _captureWorkspaceMutationContext: () => ({ workspace: 'qa300', generation: 0 }),
    _collectWorkspaceBundleFiles: async () => ({ files: { ...files }, skipped: [] }),
    openedFiles: {},
    currentFile: () => path
  })
  assert.deepEqual(result.files, decision === 'block' ? { 'Public.sol': files['Public.sol'] } : files)
  assert.deepEqual(result.safetyWarnings.map(w => w.path), decision === 'review' ? [path] : [])
  assert.deepEqual(result.warnings.map(w => w.path), decision === 'block' ? [path] : [])
}
for (const template of [
  '{{ $.Values.db.password }}', '{{ $password }}', '{{ $db.Password | quote }}',
  '{{ .Values.a | default .Values.b }}', '{{ .Values.a | default $.Values.b | quote }}',
  '{{ include "x" . }}', '{{- include "app.fullname" $ -}}'
]) {
  test('QA300 Nov18 allows reference ' + template, () => policy(entry(JSON.stringify(template)), 'allow'))
  test('QA300 Nov18 keeps adjacent literal ' + template, () => policy(entry(JSON.stringify(template)) + '\n' + entry(marker), 'block'))
}
for (const template of [
  '{{ .Values.a | default "' + marker + '" }}', '{{ "' + marker + '" | default .Values.b }}',
  '{{ include "x" . }}' + marker, '{{ include "x" "' + marker + '" }}',
  '{{ printf "%s" "' + marker + '" }}', '{{ $password }}:5432'
]) test('QA300 Nov18 protects credential template with data ' + template, () => policy(entry(JSON.stringify(template)), 'block'))
for (const sibling of [
  '"{{ include "app.fullname" . }}"', '{{ include "app.fullname" . }}',
  '{{ .Values.host }}:{{ .Values.port }}', '{{ include "app.fullname" . }}:5432', 'db.local:5432'
]) {
  const host = '  - name: DB_HOST\n    value: ' + sibling
  for (const order of ['before', 'after']) {
    test('QA300 Nov18 public sibling ' + sibling + ' ' + order, () => policy(order === 'before' ? host + '\n' + entry('"{{ $.Values.db.password }}"') : entry('"{{ $.Values.db.password }}"') + '\n' + host, 'allow'))
    test('QA300 Nov18 secret sibling ' + sibling + ' ' + order, () => policy(order === 'before' ? host + '\n' + entry(marker) : entry(marker) + '\n' + host, 'block'))
  }
}
for (const [id, lines, decision] of [
  ['existing secret flow', cond('    valueFrom:\n      secretKeyRef: { name: db, key: password }', '    value: "{{ .Values.a | default .Values.b }}"'), 'allow'],
  ['existing secret flow with literal', cond('    valueFrom:\n      secretKeyRef: { name: db, key: password }', '    value: ' + marker), 'block'],
  ['existing secret first', cond(secret, '    value: "{{ .Values.db.password }}"'), 'allow'],
  ['existing secret second', cond('    value: "{{ $password }}"', secret), 'allow'],
  ['same entry unsafe then', cond('    value: ' + marker, secret), 'block'],
  ['same entry unsafe else', cond(secret, '    value: ' + marker), 'block'],
  ['post-conditional literal', cond(secret, '    value: "{{ $password }}"', '\n    value: ' + marker), 'review'],
  ['separate public item', cond(secret, '    value: "{{ $password }}"', '\n  - name: NOTE\n    value: hello'), 'allow'],
  ['separate credential item', cond(secret, '    value: "{{ $password }}"', '\n  - name: DB_PASSWORD_CI\n    value: ' + marker), 'block'],
  ['nested value in else', cond(secret, '    metadata:\n      value: "{{ $password }}"'), 'review'],
  ['alias instead of concrete valueFrom', cond('    valueFrom: *secret', '    value: "{{ $password }}"'), 'review'],
  ['malformed branch', cond(secret, '    value: "unterminated'), 'review'],
  ['different name by branch', '  {{- if .Values.usePassword }}\n  - name: DB_PASSWORD\n  {{- else }}\n  - name: DB_HOST\n  {{- end }}\n    value: ' + marker, 'review']
]) test('QA300 Nov18 ' + id, () => policy(lines, decision))

for (const [value, expected] of [
  ['{{ $password }}', 'allow'],
  ['{{ include "app.fullname" . }}', 'allow'],
  ['{{ .Values.a | default .Values.b }} # reference', 'allow'],
  ['{{ .Values.a | default "' + marker + '" }}', 'block'],
  ['{{ "' + marker + '" }} # actual data', 'block'],
  ['{{ include "app.fullname" . }}:5432', 'block']
]) {
  for (const outer of [false, true]) test('QA300 Nov18 bare action ' + value + ' outer ' + outer, () => policy(entry(value), expected, outer))
}

test('QA300 Nov18 ambiguous mapping value still needs review', () => policy('  - name: DB_PASSWORD\n    value: { lookup: unresolved }', 'review', false))
test('QA300 Nov18 reference with pipe in its required message', () => policy(entry(JSON.stringify('{{ required "password | passphrase missing" $.Values.p | quote }}')), 'allow'))
test('QA300 Nov18 quoted YAML field with unquoted literal action', () => policy('  - "name": DB_PASSWORD\n    "value": {{ "' + marker + '" }}', 'block', false))

for (const [label, binding, ref, expected] of [
  ['variable literal', '{{- $password := "' + marker + '" -}}', '{{ $password }}', 'block'],
  ['variable direct alias', '{{- $q := "' + marker + '" -}}\n{{- $p := $q -}}', '{{ $p }}', 'block'],
  ['variable literal fallback', '{{- $p := .Values.p | default "' + marker + '" -}}', '{{ $p | quote }}', 'block'],
  ['independent definition scope', '{{- define "unrelated" -}}{{- $password := "' + marker + '" -}}{{ $password }}{{- end -}}\n{{- $password := $.Values.db.password -}}', '{{ $password }}', 'allow'],
  ['independent condition scope', '{{- $p := .Values.p -}}\n{{- if .Values.enabled -}}{{- $p := "' + marker + '" -}}{{- end -}}', '{{ $p }}', 'allow'],
  ['variable reference', '{{- $p := $.Values.p -}}', '{{ $p | quote }}', 'allow'],
  ['variable error message', '{{- $p := required "password is required" .Values.p -}}', '{{ $p }}', 'allow'],
  ['unrelated variable', '{{- $title := "' + marker + '" -}}', '{{ $p }}', 'allow'],
  ['literal in required message only', '{{- $title := "' + marker + '" -}}', '{{ required "missing $title value" .Values.p }}', 'allow'],
  ['static named template', '{{- define "app.credential" -}}' + marker + '{{- end -}}', '{{ include "app.credential" . }}', 'block'],
  ['unrelated named template', '{{- define "app.title" -}}' + marker + '{{- end -}}', '{{ include "app.credential" . }}', 'allow'],
  ['lookup in named template', '{{- define "app.credential" -}}{{ .Values.pass }}{{- end -}}', '{{ include "app.credential" . }}', 'allow']
]) test('QA300 Nov18 local Helm binding ' + label, () => policy(entry(JSON.stringify(ref)), expected, true, binding + '\n'))
