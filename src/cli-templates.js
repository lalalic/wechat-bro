'use strict'

/**
 * cli-templates.js — which AI CLI answers each chat.
 *
 * A CLI template is a one-line shell command with `{var}` placeholders (see
 * PLACEHOLDERS). It is referred to by NAME: a built-in (BUILTIN_TEMPLATES) or
 * one the owner defines under `templates`. The owner sets them in
 * `<data dir>/cli-templates.json` — from the WeChat UI (命令行 tab), or with
 * `wechat-bro cli …` — and an agent md can name one with `cli: <name>`:
 *
 *   {
 *     "templates": {                              // named templates, optional
 *       "claude-fast": "claude -p --model haiku < {task}"
 *     },
 *     "default": "claude",                       // global default, optional
 *     "contacts": {                               // per chat, optional
 *       "Alice": "codex",
 *       "Family": "claude-fast",
 *       "Work": "my-agent --prompt-file {task-path}"   // inline line also OK
 *     }
 *   }
 *
 * Resolution for one dispatch, first match wins:
 *   1. contacts[<chat>]          per-chat choice
 *   2. agent md `cli: <name>`    the agent asks for a named template
 *   3. default                   global default
 *   4. the agent's harness       `start --harness <name>` (which overrides
 *                                every agent, as before) or the agent md's
 *                                `harness:` frontmatter
 *   5. pi
 * A name that is not defined is skipped (and reported as `missing`), so a
 * deleted template never runs as a shell command. With no file and no
 * `cli:` key, behaviour is exactly what it was before this file existed.
 * The file is re-read on every dispatch, so changes apply to the next message.
 */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const FILE_NAME = 'cli-templates.json'
const MAX_TEMPLATE = 4096

/** Built-in templates, one per supported CLI: each CLI's own headless,
 *  approval and session flags are baked in. Everything dispatch fills per
 *  message stays a {var} placeholder. The `||` fallbacks cover a CLI's
 *  "no session yet" error on resume (first message of a chat).
 *  - pi:      --session-id creates the session if missing; task via @file.
 *             `npx` so a global pi install is never required.
 *  - claude:  sessions are per-cwd (contact root), so --continue resumes this
 *             contact's last conversation; prompt via stdin.
 *  - codex:   resume --last is scoped to the cwd; `exec -` reads the prompt
 *             from stdin; --skip-git-repo-check because contact roots are not
 *             repos; full access so the agent can run wechat-bro send commands.
 *  - copilot: --continue resumes the last local session (per cwd); "$(cat …)"
 *             passes the prompt (copilot -p takes no stdin); -s keeps stdout
 *             to the agent's reply so the JSON result line parses cleanly. */
const BUILTIN_TEMPLATES = {
  pi: 'npx pi -p --session-dir {session-dir} --session-id {session-id} --thinking off --no-skills @{task}',
  claude: 'claude -p --dangerously-skip-permissions --continue < {task} 2>/dev/null || claude -p --dangerously-skip-permissions < {task}',
  codex: 'codex exec resume --last --skip-git-repo-check --sandbox danger-full-access "$(cat {task-path})" 2>/dev/null || codex exec --skip-git-repo-check --sandbox danger-full-access - < {task-path}',
  copilot: 'copilot --continue -p "$(cat {task})" --allow-all -s 2>/dev/null || copilot -p "$(cat {task})" --allow-all -s',
}

/** Other agent CLIs worth offering when they are installed. They have no
 *  built-in template (their headless flags vary), so the UI offers a starter
 *  line that passes the task text as one argument, for the owner to adjust. */
const KNOWN_CLIS = ['dsh', 'gemini', 'hermes', 'opencode', 'cursor-agent', 'qwen', 'goose', 'aider', 'amp', 'kimi']

const PLACEHOLDERS = [
  { key: '{task}', zh: '任务文件名（相对于工作目录），内容是本条消息和上下文' },
  { key: '{task-path}', zh: '任务文件的绝对路径' },
  { key: '{cwd}', zh: '该聊天的工作目录（绝对路径）' },
  { key: '{session-dir}', zh: '会话历史目录（绝对路径）' },
  { key: '{session-id}', zh: '会话 ID，用于续接同一段对话' },
  { key: '{contact}', zh: '联系人或群名' },
  { key: '{name}', zh: 'Agent 名称' },
  { key: '{timeout}', zh: '超时时间（秒）' },
]

function file(dataDir) { return path.join(dataDir, FILE_NAME) }

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

/** A template name: letters, digits, `_` `.` `-`, up to 40 characters. */
function isName(value) {
  return typeof value === 'string' && /^[\p{L}\p{N}_.-]{1,40}$/u.test(value)
}

/** True when a value is a command line rather than a name. */
function isLine(value) {
  return typeof value === 'string' && /\{task(-path)?\}/.test(value)
}

function revision(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function cleanTemplate(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Read the settings file. A missing or unreadable file means "not set". */
function readRaw(dataDir) {
  let text = ''
  try { text = fs.readFileSync(file(dataDir), 'utf8') } catch {}
  let data = {}
  if (text.trim()) {
    try { data = JSON.parse(text) } catch { data = {} }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {}
  const contacts = {}
  if (data.contacts && typeof data.contacts === 'object' && !Array.isArray(data.contacts)) {
    for (const [name, tpl] of Object.entries(data.contacts)) {
      const clean = cleanTemplate(tpl)
      if (clean) contacts[name] = clean
    }
  }
  const templates = {}
  if (data.templates && typeof data.templates === 'object' && !Array.isArray(data.templates)) {
    for (const [name, tpl] of Object.entries(data.templates)) {
      const clean = cleanTemplate(tpl)
      if (clean && isName(name) && !Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, name)) templates[name] = clean
    }
  }
  return { text, settings: { default: cleanTemplate(data.default), contacts, templates } }
}

function loadSettings(dataDir) { return readRaw(dataDir).settings }

/** Look one value up: a built-in name, a named template, or an inline line.
 *  Returns null for a name that is not defined. */
function lookup(value, templates = {}) {
  if (has(BUILTIN_TEMPLATES, value)) return { builtin: value, named: null, template: BUILTIN_TEMPLATES[value] }
  if (has(templates, value)) return { builtin: null, named: value, template: templates[value] }
  if (isLine(value)) return { builtin: null, named: null, template: value }
  return null
}

/** Expand a name to its command line; an inline line passes through. */
function expandTemplate(value, templates = {}) {
  const found = lookup(value, templates)
  return found ? found.template : value
}

/** The effective template for one dispatch. `agentHarness` is the agent's
 *  `harness` after any `--harness` flag was applied; `agentCli` its `cli:`
 *  key. `contact` is null for the orchestrator's own (filehelper) task,
 *  which has no per-chat choice. */
function resolveTemplate({ dataDir, contact = null, agentHarness = null, agentCli = null } = {}) {
  const settings = dataDir ? loadSettings(dataDir) : { default: null, contacts: {}, templates: {} }
  const missing = []
  const candidates = [
    ['contact', contact && has(settings.contacts, contact) ? settings.contacts[contact] : null],
    ['agent-cli', cleanTemplate(agentCli)],
    ['default', settings.default],
  ]
  for (const [source, value] of candidates) {
    if (!value) continue
    const found = lookup(value, settings.templates)
    if (found) return { value, source, missing, ...found }
    missing.push(value)
  }
  // Legacy harness: any custom shell line passed through, as before.
  const harness = cleanTemplate(agentHarness)
  if (harness) {
    const found = lookup(harness, settings.templates) || { builtin: null, named: null, template: harness }
    return { value: harness, source: 'agent', missing, ...found }
  }
  return { value: 'pi', source: 'builtin', missing, builtin: 'pi', named: null, template: BUILTIN_TEMPLATES.pi }
}

/** Short display name of a resolved template. */
function displayName(resolved) {
  return resolved.builtin || resolved.named || 'custom'
}

/** True when the effective template is Codex (required by resident mode). */
function isCodex(resolved) {
  return !!resolved && resolved.builtin === 'codex'
}

function validateTemplate(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new Error('命令行模板必须是文本')
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > MAX_TEMPLATE) throw new Error('命令行模板不能超过 4096 个字符')
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error('命令行模板只能是一行，不能包含换行或控制字符')
  if (!has(BUILTIN_TEMPLATES, trimmed) && !isLine(trimmed)) {
    throw new Error('自定义模板必须包含 {task} 或 {task-path}，否则 CLI 拿不到消息')
  }
  return trimmed
}

/** A choice for the default or a chat: a known name, or an inline line. */
function validateChoice(value, templates) {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null
  if (typeof value === 'string' && isName(value.trim()) && !isLine(value)) {
    const name = value.trim()
    if (has(BUILTIN_TEMPLATES, name) || has(templates, name)) return name
    throw new Error('没有名为「' + name + '」的命令行模板')
  }
  return validateTemplate(value)
}

/** Where a named template is in use (the default and chats). */
function usesOf(settings, name) {
  const uses = []
  if (settings.default === name) uses.push('全局默认')
  for (const [chat, value] of Object.entries(settings.contacts)) if (value === name) uses.push(chat)
  return uses
}

function writeAtomic(target, content) {
  const dir = path.dirname(target)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, '.' + path.basename(target) + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp')
  try {
    fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, target)
  } finally {
    try { fs.unlinkSync(temp) } catch {}
  }
}

/** Change one setting and write the file.
 *  - scope 'default':  set or clear (empty) the global default
 *  - scope 'contact':  set or clear one chat's choice (`context` = chat name)
 *  - scope 'template': define, replace or delete (empty) the template `name`
 *  A choice is a built-in or defined name, or an inline line with {task} or
 *  {task-path}. `expectedRevision`, when given, must match the file as read. */
function saveTemplate(dataDir, { scope, context = null, name = null, template = null, expectedRevision } = {}) {
  if (!['default', 'contact', 'template'].includes(scope)) throw new Error('不支持的范围')
  const { text, settings } = readRaw(dataDir)
  if (expectedRevision !== undefined && expectedRevision !== revision(text)) {
    throw new Error('命令行设置已被修改，请重新读取后再保存')
  }
  if (scope === 'template') {
    const key = typeof name === 'string' ? name.trim() : ''
    if (!isName(key)) throw new Error('模板名称只能用字母、数字、_ . -，最多 40 个字符')
    if (has(BUILTIN_TEMPLATES, key)) throw new Error('「' + key + '」是内置模板名，请换一个名称')
    const line = validateTemplate(template)
    if (line && !isLine(line)) throw new Error('命名模板必须是一行包含 {task} 或 {task-path} 的命令')
    if (line) settings.templates[key] = line
    else {
      const uses = usesOf(settings, key)
      if (uses.length) throw new Error('模板「' + key + '」正在被使用：' + uses.join('、') + '。请先改掉再删除')
      delete settings.templates[key]
    }
  } else {
    const value = validateChoice(template, settings.templates)
    if (scope === 'default') settings.default = value
    else {
      if (typeof context !== 'string' || !context.trim()) throw new Error('请先选择联系人或群')
      if (value) settings.contacts[context] = value
      else delete settings.contacts[context]
    }
  }
  const out = {}
  if (Object.keys(settings.templates).length) out.templates = settings.templates
  if (settings.default) out.default = settings.default
  if (Object.keys(settings.contacts).length) out.contacts = settings.contacts
  const next = JSON.stringify(out, null, 2) + '\n'
  writeAtomic(file(dataDir), next)
  return { settings, revision: revision(next) }
}

/** Find executables on PATH (no shell, no process spawn). */
function findOnPath(name, envPath = process.env.PATH || '') {
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    try {
      const stat = fs.statSync(candidate)
      if (stat.isFile()) { fs.accessSync(candidate, fs.constants.X_OK); return candidate }
    } catch {}
  }
  return null
}

/** The CLIs the owner can pick from in this environment. Built-ins are
 *  always listed (marked installed or not); other known agent CLIs are listed
 *  only when found on PATH, with a starter template. pi runs through npx, so
 *  it counts as available whenever npx is. */
function detectClis(envPath = process.env.PATH || '') {
  const list = []
  for (const name of Object.keys(BUILTIN_TEMPLATES)) {
    const bin = name === 'pi' ? (findOnPath('pi', envPath) || findOnPath('npx', envPath)) : findOnPath(name, envPath)
    list.push({ name, builtin: true, installed: !!bin, path: bin, template: BUILTIN_TEMPLATES[name] })
  }
  for (const name of KNOWN_CLIS) {
    const bin = findOnPath(name, envPath)
    if (bin) list.push({ name, builtin: false, installed: true, path: bin, template: `${name} "$(cat {task-path})"` })
  }
  return list
}

module.exports = {
  FILE_NAME, BUILTIN_TEMPLATES, KNOWN_CLIS, PLACEHOLDERS,
  loadSettings, readRaw, resolveTemplate, expandTemplate, lookup, displayName, isCodex,
  isName, isLine, validateTemplate, validateChoice, saveTemplate, detectClis, findOnPath, revision,
}
