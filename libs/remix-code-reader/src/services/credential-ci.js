/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */
import { yamlDocuments, fields, items } from './credential-yaml.js'
import { DEFAULT_SCHEMA, Type } from 'js-yaml'

const azureCollections = {
  pipeline: { stages: 'stage', jobs: 'job', steps: 'step' },
  stage: { jobs: 'job' },
  job: { steps: 'step' },
  step: {}
}
const azureMacro = /^\$\([A-Za-z_][\w.-]*\)$|^\$\[\s*variables\.[A-Za-z_][\w.-]*\s*\]$/
// Recognize the tag as inert scalar data, never decrypt or interpret it.
const ciSchema = DEFAULT_SCHEMA.extend(new Type('!vault', { kind: 'scalar' }))

// Only recognized CI files get these container semantics. An unrelated YAML
// property called commands, or a Groovy string containing sh, remains data.
export function ciDialect (path) {
  if (/(?:^|\/)Jenkinsfile(?:\.[\w.-]+)?$/i.test(path)) return 'jenkins'
  if (/(?:^|\/)azure-pipelines?(?:\.[\w.-]+)?\.ya?ml$/i.test(path)) return 'azure'
  if (/(?:^|\/)\.cirrus\.ya?ml$/i.test(path)) return 'cirrus'
  if (/(?:^|\/)\.drone(?:\.[\w.-]+)?\.ya?ml$/i.test(path)) return 'drone'
  if (/(?:^|\/)(?:Taskfile(?:\.dist)?(?:\.ya?ml)?)$/i.test(path)) return 'taskfile'
  if (/\.ya?ml$/i.test(path) && /(?:^|\/)(?:ansible|roles|tasks|handlers|playbooks?)(?:\/|\.ya?ml$)/i.test(path)) return 'ansible'
}

export function yamlCIRegions (text, dialect, credentialName) {
  const regions = []
  const seen = new WeakMap(); const sharedScripts = new Set()
  const readOnly = value => value && typeof value === 'object'
    ? { kind: Array.isArray(value) ? 'sequence' : 'mapping', resolved: value } : { kind: 'scalar', value, shared: true }
  // Follow the decoded data only at known CI task/command positions. Cache
  // visits by source object and schema position: cyclic or repeated aliases
  // never expand the graph. Merged keys explicitly overridden by the local
  // task retain their exact source ranges; inherited commands are read-only.
  function taskEntries (node, role, sequence = false) {
    const direct = node?.children ? (sequence ? items(node) : fields(node)) : []
    const data = node?.resolved
    if (!data || sequence !== Array.isArray(data)) return direct
    if (!seen.has(data)) seen.set(data, new Set())
    if (seen.get(data).has(role)) return direct
    seen.get(data).add(role)
    if (sequence) return data.map(readOnly)
    const keys = new Set(direct.map(([key]) => key))
    return direct.concat(Object.entries(data).filter(([key]) => !keys.has(key)).map(([key, value]) => [key, readOnly(value)]))
  }
  function collect (node, macro = false) {
    if (!(node?.kind === 'scalar' || node?.alias) || typeof node.value !== 'string') return
    if (macro && !azureMacro.test(node.value)) return
    if (node.shared || node.alias) {
      if (!macro && !sharedScripts.has(node.value)) {
        sharedScripts.add(node.value)
        regions.push({ payload: node.value, inspectOnly: true })
      }
      return
    }
    // Preserve the surrounding indentation, list delimiter and any comments.
    // A comment or explicit tag/anchor between the key and scalar is not part
    // of the decoded value. Leave that spelling to the ordinary scanner.
    const raw = text.slice(node.start, node.end)
    const start = node.start + raw.length - raw.trimStart().length
    const end = node.start + raw.trimEnd().length
    if (/[#!]/.test(text[start]) || (/^[|>]/.test(text[start]) && /#/.test(text.slice(start, end).split(/\r?\n/, 1)[0]))) return
    regions.push({ start, end, payload: node.value, macro })
  }
  function azure (mapping, container = 'pipeline') {
    for (const [key, value] of fields(mapping)) {
      if (key === (container === 'step' ? 'env' : 'variables')) {
        for (const [name, scalar] of fields(value)) if (credentialName(name)) collect(scalar, true)
      } else if (container === 'step' && key === 'bash') {
        collect(value)
      } else if (Object.hasOwn(azureCollections[container], key)) {
        for (const item of items(value)) azure(item, azureCollections[container][key])
      }
    }
  }
  function posixExecutor (mapping) {
    const shell = value => typeof value === 'string' && /^(?:.*\/)?(?:ba|da|k|z)?sh$/.test(value)
    if (mapping.resolved) return !Object.hasOwn(mapping.resolved, 'executable') || shell(mapping.resolved.executable)
    const executor = fields(mapping).find(([key]) => key === 'executable')
    return !executor || shell(executor[1].value)
  }
  function ansibleTasks (sequence) {
    for (const item of taskEntries(sequence, 'tasks', true)) {
      const entries = taskEntries(item, 'task')
      const args = entries.find(([key]) => key === 'args')
      if (args && (args[1].kind !== 'mapping' || !posixExecutor(args[1]))) continue
      for (const [name, value] of entries) {
        if (name === 'shell' || name === 'ansible.builtin.shell') {
          if (value.kind === 'mapping') {
            if (!posixExecutor(value)) continue
            for (const [key, command] of taskEntries(value, 'shell')) if (key === 'cmd') collect(command)
          } else collect(value)
        }
      }
    }
  }
  for (const root of yamlDocuments(text, ciSchema, true)) {
    if (dialect === 'azure') { azure(root); continue }
    if (dialect === 'ansible') {
      ansibleTasks(root)
      for (const play of taskEntries(root, 'plays', true)) {
        for (const [key, value] of taskEntries(play, 'play')) if (['tasks', 'pre_tasks', 'post_tasks', 'handlers'].includes(key)) ansibleTasks(value)
      }
      continue
    }
    for (const [key, value] of dialect === 'cirrus' ? taskEntries(root, 'pipeline') : fields(root)) {
      if (dialect === 'cirrus' && /(?:^|_)task$/.test(key)) {
        for (const [field, commands] of taskEntries(value, 'task')) {
          if (!/(?:^|_)script$/.test(field)) continue
          if (commands.kind === 'scalar' || (commands.alias && typeof commands.value === 'string')) collect(commands)
          else for (const command of taskEntries(commands, 'scripts', true)) collect(command)
        }
      } else if (dialect === 'drone' && key === 'steps') {
        for (const step of items(value)) {
          for (const [name, commands] of fields(step)) if (name === 'commands') for (const command of items(commands)) collect(command)
        }
      } else if (dialect === 'taskfile' && key === 'tasks') {
        for (const [, task] of fields(value)) {
          for (const [name, commands] of fields(task)) {
            if (name !== 'cmds') continue
            for (const command of items(commands)) {
              if (command.kind === 'mapping') {
                for (const [key, script] of fields(command)) if (key === 'cmd') collect(script)
              } else collect(command)
            }
          }
        }
      }
    }
  }
  return regions
}

const groovyQuote = (text, at) => text.startsWith(text[at].repeat(3), at) ? text[at].repeat(3) : text[at]

// A GString can contain nested quoted strings and balanced expressions.
// Consume lexically, never evaluate Groovy or look for an sh step inside one.
function groovyStringEnd (text, start, quote) {
  const stack = [quote]
  let at = start + quote.length
  while (at < text.length) {
    const top = stack.at(-1)
    if (text.startsWith(top, at)) {
      at += top.length; stack.pop()
      if (!stack.length) return at
    } else if (top === '}') {
      if (text.startsWith('//', at)) {
        const end = text.indexOf('\n', at + 2); at = end < 0 ? text.length : end + 1
      } else if (text.startsWith('/*', at)) {
        const end = text.indexOf('*/', at + 2); if (end < 0) return -1; at = end + 2
      } else if (text[at] === '"' || text[at] === "'") {
        const nested = groovyQuote(text, at); stack.push(nested); at += nested.length
      } else { if (text[at] === '{') stack.push('}'); at++ }
    } else if (top === '/$' && text[at] === '$' && (text[at + 1] === '$' || text[at + 1] === '/')) at += 2
    else if (text[at] === '\\' && top !== '/$' && (top !== '/' || text[at + 1] === '/')) at += 2
    else if (top[0] !== "'" && text.startsWith('${', at)) { stack.push('}'); at += 2 } else at++
  }
  return -1
}

// Recognize complete, simple Groovy arguments to the sh step. Unsupported
// interpolation in a credential-bearing step is reviewable rather than
// treated as an ordinary shell expansion.
export function jenkinsCIRegions (text) {
  const regions = []
  let previous = ''; let openCall = false
  for (let at = 0; at < text.length;) {
    const char = text[at]
    if (/\s/.test(char)) { at++; continue }
    if (text.startsWith('//', at)) { const end = text.indexOf('\n', at + 2); at = end < 0 ? text.length : end + 1; continue }
    if (text.startsWith('/*', at)) { const end = text.indexOf('*/', at + 2); if (end < 0) break; at = end + 2; continue }
    // Slashy strings are expressions, unlike the division operator following
    // an operand. Dollar-slashy literals have an unambiguous opener.
    if (text.startsWith('$/', at) || (char === '/' && (!previous || '({[=:~!,;'.includes(previous) || previous === 'return' || previous === 'case'))) {
      const end = groovyStringEnd(text, at, char === '$' ? '/$' : '/')
      if (end < 0) break
      previous = 'value'; openCall = false; at = end; continue
    }
    if (char === '"' || char === "'") {
      const start = at
      const quote = groovyQuote(text, at)
      at = groovyStringEnd(text, start, quote)
      if (at < 0) break
      if (previous === 'sh' || openCall) {
        const tail = openCall ? /^[ \t]*\)[ \t]*(?=[;}\r\n]|\/\/|$)/ : /^[ \t]*(?=[;}\r\n]|\/\/|$)/
        if (tail.test(text.slice(at))) {
          const raw = text.slice(start + quote.length, at - quote.length)
          const dynamic = char === '"' && raw.replace(/\$\{(?:env\.)?[a-z_]\w*\}/gi, '').includes('${')
          const unsupported = char === '"' ? /\\[^"\\$]/.test(raw) : /\\[^'\\]/.test(raw)
          if (!dynamic && !unsupported) {
            const payload = raw.replace(/\\(['"\\$])/g, '$1')
            const script = char === '"' ? payload.replace(/\$\{env\.([a-z_]\w*)\}/gi, (_, name) => '${' + name + '}') : payload
            regions.push({ start, end: at, payload: script })
          } else if (/password|mysql|mariadb|pg_dump|psql|curl/i.test(raw)) regions.push({ review: true })
        }
      }
      previous = 'value'; openCall = false
    } else if (/[a-zA-Z_$]/.test(char)) {
      const start = at++
      while (at < text.length && /[\w$]/.test(text[at])) at++
      previous = previous === '.' ? 'member' : text.slice(start, at)
      openCall = false
    } else {
      openCall = char === '(' && previous === 'sh'
      previous = char; at++
    }
  }
  return regions
}
