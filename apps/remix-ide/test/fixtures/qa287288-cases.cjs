/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
'use strict'
/* eslint-disable no-template-curly-in-string */
// Only the forms listed in TRONIDE-287/288, with direct public/reference controls.
const cases = []
const add = (id, path, content, expected) => cases.push({ id, path, content, expected })
const secret = 'QaScoped287288x7Hk'
const key = 'AIzaSyQaScoped287288abcdefghijklmnop'
for (const [id, url] of [
  ['query', 'https://corsproxy.example/?https://api.example/data&key=' + key],
  ['comma', 'https://h.example/?urls=https://a.example/,https://b.example/&token=' + secret],
  ['relative', 'https://corsproxy.example/?//api.example/data&token=' + secret],
  ['pipe', 'https://h.example/?urls=https://a.example/|https://b.example/&token=' + secret]
]) {
  add('287-' + id, 'README.md', url, 'review')
  add('287-' + id + '-reference', 'README.md', url.replace(secret, '${TOKEN}').replace(key, '${API_KEY}'), 'allow')
}
add('287-equals-control', 'README.md', 'https://h.example/?redirect=https://a.example/&key=' + key, 'review')
add('287-inner-query-control', 'README.md', 'https://h.example/?r=https://a.example/?x=1&token=' + secret, 'review')
add('287-next-public', 'README.md', 'https://h.example/?next=https://a.example/&page=2', 'allow')
add('287-url-public', 'README.md', 'https://h.example/?url=https://cdn.example/x.json&v=3', 'allow')

const yaml = value => '```yaml\n' + value + '\n```'
for (const [id, value] of [
  ['map-password', 'password: {' + secret + '}'],
  ['map-apikey', 'api_key: {' + secret + '}'],
  ['map-value', 'password: {value: ' + secret + '}'],
  ['nested-sequence', 'password: [[' + secret + ']]'],
  ['reference-suffix', 'password: [${PW}' + secret + ']']
]) add('288-flow-' + id, 'README.md', yaml(value), 'protected')
// Reuse the existing malformed-escape policy at this new flow-map entry:
// parsing failure requests review, without adding an escape dialect or aborting export.
add('288-flow-parser-failure', 'README.md', yaml('password: {value: "' + secret + '\\q"}'), 'review')
for (const [id, value] of [
  ['map', 'password: {value: ${PW}}'], ['nested', 'password: [[${PW}]]'], ['sequence', 'password: [${PW}]']
]) add('288-flow-' + id + '-reference', 'README.md', yaml(value), 'allow')

const compose = command => 'services:\n  app:\n    image: example.invalid/not-pulled:fixture\n    ' + command
const pod = command => 'apiVersion: v1\nkind: Pod\nspec:\n  containers:\n    - name: app\n      image: example.invalid/not-pulled:fixture\n      ' + command.replace(/\n/g, '\n  ')
for (const [context, path, wrap] of [['compose', 'docker-compose.yml', compose], ['k8s', 'k8s/pod.yaml', pod]]) {
  for (const [shape, command] of [
    ['scalar', 'command: API_KEY=' + secret + ' node app.js'],
    ['env-list', 'command:\n      - env\n      - API_KEY=' + secret + '\n      - node'],
    ['env-flow', 'command: ["env","API_KEY=' + secret + '","node"]']
  ]) {
    add('288-' + context + '-' + shape, path, wrap(command), 'protected')
    add('288-' + context + '-' + shape + '-reference', path, wrap(command.replace(secret, '${API_KEY}')), 'allow')
  }
}

const docker = (header, run) => 'FROM alpine\n' + header + '\nRUN ' + run + ' <<EOF\nSELECT 1;\nEOF'
for (const [id, selection] of [
  ['pwsh', '["pwsh","-c"]'], ['cmd', '["cmd","/S","/C"]'],
  ['busybox', '["/bin/busybox","sh","-c"]'], ['env', '["/usr/bin/env","bash","-c"]']
]) add('288-docker-heredoc-' + id, 'Dockerfile', docker('SHELL ' + selection, 'mysql -u root -p' + secret + ' app'), 'protected')
for (const [id, run] of [
  ['assignment', 'API_KEY="$API_KEY" python3 -'], ['option', 'node app.js --password="$DB_PASSWORD"']
]) {
  add('288-docker-quoted-' + id + '-reference', 'Dockerfile', docker('ARG API_KEY', run), 'allow')
  add('288-docker-quoted-' + id + '-literal', 'Dockerfile', docker('ARG API_KEY', run.replace(/\$(?:API_KEY|DB_PASSWORD)/g, secret)), 'protected')
}
for (const [id, selection] of [['env', '["/usr/bin/env","bash","-c"]'], ['busybox', '["/bin/busybox","sh","-c"]']]) {
  for (const [kind, value] of [['reference', '$DB_PASSWORD'], ['literal', secret]]) {
    add('288-docker-shell-' + id + '-' + kind, 'Dockerfile', 'FROM alpine\nSHELL ' + selection + '\nRUN mysql -u root -p"' + value + '"', kind === 'reference' ? 'allow' : 'protected')
  }
}

for (const [id, command] of [
  ['docker-exec', 'docker exec db mysql -u root -p' + secret],
  ['compose-exec', 'docker compose exec db mysql -p' + secret],
  ...['mysqladmin', 'mysqlimport', 'mysqlcheck', 'mariadb-dump'].map(command => [command, command + ' -u root -p' + secret]),
  ['mysql-pwd', 'MYSQL_PWD=' + secret + ' mysql -u root'],
  ['eval-double', 'eval "curl -u qa:' + secret + ' https://h"'],
  ['eval-single', "eval 'tool --api-key=" + secret + "'"],
  ['su', 'su -c "curl -u qa:' + secret + ' https://h"'],
  ['ssh', 'ssh host "curl -u qa:' + secret + ' https://h"'],
  ['docker-shell', 'docker exec x sh -c "curl -u qa:' + secret + ' https://h"'],
  ['cmd-value', 'CMD="curl -u qa:' + secret + ' https://h"'],
  ['alias', 'alias c="curl -u qa:' + secret + ' https://h"']
]) {
  add('288-command-' + id, 'run.sh', command, 'protected')
  add('288-command-' + id + '-reference', 'run.sh', command.replace(secret, '${QA_PASSWORD}'), 'allow')
}
add('288-command-no-password', 'run.sh', 'docker exec db mysql -u root app\nmysqladmin -u root status', 'allow')
add('288-command-mysql-pwd-output', 'run.sh', 'MYSQL_PWD=$(printf ' + secret + ') mysql -u root', 'review')
add('288-command-mysql-pwd-output-reference', 'run.sh', 'MYSQL_PWD=$(cat /run/secrets/db) mysql -u root', 'allow')
add('288-mk-printf', 'build/rules.mk', 'PASSWORD := $(shell printf ' + secret + ')', 'protected')
add('288-mk-echo', 'build/rules.mk', 'GITHUB_TOKEN := $(shell echo ' + secret + ')', 'protected')
add('288-mk-reference', 'build/rules.mk', 'PASSWORD := $(shell printf "%s" "$$DB_PASSWORD")\nGITHUB_TOKEN ?= $(GITHUB_TOKEN)', 'allow')

// QA return 89754: only the three reported switches and two healthcheck sinks.
for (const [id, command] of [
  ['docker-it', 'docker exec -it db mysql -u root -p' + secret],
  ['compose-T', 'docker compose exec -T db mysql -p' + secret],
  ['ssh-t', 'ssh -t host "curl -u qa:' + secret + '"']
]) {
  add('288-returned-' + id, 'run.sh', command, 'review')
  add('288-returned-' + id + '-reference', 'run.sh', command.replace(secret, '${QA_PASSWORD}'), 'allow')
}
for (const [id, command] of [
  ['mysqladmin', 'mysqladmin ping -u root -p$$MYSQL_ROOT_PASSWORD'],
  ['mysql-pwd', 'MYSQL_PWD=$$MYSQL_ROOT_PASSWORD mysqladmin ping -u root']
]) {
  for (const [kind, body] of [['reference', command], ['literal', command.replace('$$MYSQL_ROOT_PASSWORD', secret)]]) {
    add('288-returned-healthcheck-' + id + '-' + kind, 'docker-compose.yml',
      // TRONIDE-302 names MYSQL_PWD a password, so its literal is handled like
      // DB_PASSWORD's (blocked); the mysqladmin -p sink remains a review.
      compose('healthcheck:\n      test: ' + JSON.stringify(['CMD-SHELL', body])), kind === 'reference' ? 'allow' : id === 'mysql-pwd' ? 'block' : 'review')
  }
}

module.exports = { cases, secret, key }
