'use strict'

/**
 * cli-templates.js — which AI CLI answers each chat.
 *
 * A CLI template is a shell command line with `{var}` placeholders (see
 * PLACEHOLDERS) or the bare NAME of a built-in template (BUILTIN_TEMPLATES).
 * The owner sets them in `<data dir>/cli-templates.json`, usually from the
 * WeChat UI (命令行 tab):
 *
 *   {
 *     "default": "claude",                       // global default, optional
 *     "contacts": {                               // per chat, optional
 *       "Alice": "codex",
 *       "Family": "my-agent --prompt-file {task-path}"
 *     }
 *   }
 *
 * Resolution for one dispatch, first match wins:
 *   1. contacts[<chat>]          per-chat template
 *   2. default                   global default template
 *   3. the agent's harness       `start --harness <name>` (which overrides
 *                                every agent, as before) or the agent md's
 *                                `harness:` frontmatter
 *   4. pi
 * With no file, behaviour is exactly what it was before this file existed.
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
  return { text, settings: { default: cleanTemplate(data.default), contacts } }
}

function loadSettings(dataDir) { return readRaw(dataDir).settings }

/** Expand a bare built-in name to its command line; anything else (a custom
 *  template) passes through. */
function expandTemplate(value) {
  return BUILTIN_TEMPLATES[value] || value
}

/** The effective template for one dispatch. `agentHarness` is the agent's
 *  `harness` after any `--harness` flag was applied. `contact` is null for
 *  the orchestrator's own (filehelper) task, which only takes the default. */
function resolveTemplate({ dataDir, contact = null, agentHarness = null } = {}) {
  const settings = dataDir ? loadSettings(dataDir) : { default: null, contacts: {} }
  let value = null
  let source = null
  if (contact && Object.prototype.hasOwnProperty.call(settings.contacts, contact)) {
    value = settings.contacts[contact]; source = 'contact'
  } else if (settings.default) {
    value = settings.default; source = 'default'
  } else if (cleanTemplate(agentHarness)) {
    value = cleanTemplate(agentHarness); source = 'agent'
  } else {
    value = 'pi'; source = 'builtin'
  }
  return {
    value,
    source,
    builtin: Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, value) ? value : null,
    template: expandTemplate(value),
  }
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
  if (!BUILTIN_TEMPLATES[trimmed] && !/\{task(-path)?\}/.test(trimmed)) {
    throw new Error('自定义模板必须包含 {task} 或 {task-path}，否则 CLI 拿不到消息')
  }
  return trimmed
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

/** Set (or clear, with an empty template) the global default or one chat's
 *  template. `expectedRevision`, when given, must match the file as read. */
function saveTemplate(dataDir, { scope, context = null, template = null, expectedRevision } = {}) {
  if (!['default', 'contact'].includes(scope)) throw new Error('不支持的范围')
  const { text, settings } = readRaw(dataDir)
  if (expectedRevision !== undefined && expectedRevision !== revision(text)) {
    throw new Error('命令行设置已被修改，请重新读取后再保存')
  }
  const value = validateTemplate(template)
  if (scope === 'default') settings.default = value
  else {
    if (typeof context !== 'string' || !context.trim()) throw new Error('请先选择联系人或群')
    if (value) settings.contacts[context] = value
    else delete settings.contacts[context]
  }
  const out = {}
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
  loadSettings, readRaw, resolveTemplate, expandTemplate, isCodex,
  validateTemplate, saveTemplate, detectClis, findOnPath, revision,
}
