'use strict'

// The owner-visible WeChat UI is only a client of the existing orchestrator.
// It cannot execute shell commands, read arbitrary paths, or access WebHelm.
const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const WebSocket = require('ws')
const { loadAgents, parseFrontmatter, sanitizeFsName } = require('./orchestrator')
const cliTemplates = require('./cli-templates')

const MAX_TEXT = 64 * 1024
const MAX_REQUEST = 70 * 1024
const UI_ACTIONS = new Set(['catalog', 'control', 'agent-read', 'agent-save', 'document-read', 'document-save', 'cli-read', 'cli-save'])
const CONTROL_ACTIONS = new Set(['watch', 'unwatch', 'pause', 'resident'])

function revision(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}
function requireName(value, field) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160 || /[\u0000-\u001f]/.test(value)) {
    throw new Error(field + '名称不能为空，且必须是准确的名字')
  }
  return value
}
function forbidSymlinks(target, boundary) {
  const base = path.resolve(boundary)
  const resolved = path.resolve(target)
  if (resolved !== base && !resolved.startsWith(base + path.sep)) throw new Error('文档路径无效')
  // Ignore absent future descendants. Existing symlink components are rejected.
  let current = base
  if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('数据目录是符号链接，已拒绝')
  for (const part of path.relative(base, resolved).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('文档路径包含符号链接，已拒绝')
  }
}
function writeAtomic(file, content) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp')
  try {
    fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    try { fs.unlinkSync(temp) } catch {}
  }
}
function readVersion(file) {
  if (fs.existsSync(file) && fs.statSync(file).size > MAX_TEXT) {
    throw new Error('文档超过 64 KiB，无法在微信界面中编辑')
  }
  const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  return { content, revision: revision(content) }
}
function extractNameList(list) {
  if (!Array.isArray(list)) return []
  return list.map(item => typeof item === 'string' ? item : item && item.name).filter(name => typeof name === 'string' && name.length > 0)
}
function daemonRequest(port, request, timeout = 9000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port, { handshakeTimeout: 3500 })
    const id = 'ui-' + crypto.randomBytes(8).toString('hex')
    let done = false
    const finish = (error, data) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { ws.close() } catch {}
      error ? reject(error) : resolve(data)
    }
    const timer = setTimeout(() => finish(new Error('微信服务响应超时')), timeout)
    ws.once('open', () => ws.send(JSON.stringify({ ...request, id })))
    ws.on('message', raw => {
      let msg
      try { msg = JSON.parse(raw.toString()) } catch { return }
      if (msg.id !== id) return
      if (msg.ok) finish(null, msg.data)
      else finish(new Error(msg.error || '微信命令执行失败'))
    })
    ws.once('error', error => finish(new Error('微信服务不可用：' + error.message)))
    ws.once('close', () => { if (!done) finish(new Error('微信服务连接已断开')) })
  })
}

// Messages from the daemon/orchestrator are English; the owner's UI is
// Chinese. Known ones are translated, anything else passes through.
const ZH_ERRORS = [
  [/^(.+) is not being watched$/, (m, c) => '「' + c + '」还没有被关注'],
  [/^no routable agent for (.+)$/, (m, c) => '没有可用于「' + c + '」的 Agent'],
  [/^agent not found or not routable: (.+)$/, (m, a) => '找不到可用的 Agent：' + a],
  [/^resident mode requires the codex harness$/, () => '常驻模式只支持 Codex 命令行'],
  [/^mode must be maintainer or assistant$/, () => '模式只能是自动维护或助手'],
  [/^(pause|resident) requires on or off$/, () => '开关参数只能是开或关'],
  [/^context is required/, () => '请先选择聊天（文件传输助手由总管固定管理）'],
  [/^orchestrator request timed out/, () => '总管没有响应：请确认 wechat-bro 服务正在运行'],
  [/^orchestrator request rejected$/, () => '总管拒绝了这个请求'],
  [/^timeout$/, () => '请求超时'],
  [/^invalid json$/, () => '请求格式无效'],
]
function zhError(message) {
  const text = String(message || '')
  for (const [pattern, render] of ZH_ERRORS) {
    const match = pattern.exec(text)
    if (match) return render(...match)
  }
  return text
}

/** Chats seen in the local message log, newest first. WeChat Web only loads
 *  groups that are saved to contacts or in the recent chat list, so active
 *  groups (and some contacts) can be missing from its contact list. */
function recentChats(dataDir, { maxBytes = 4 * 1024 * 1024, limit = 80 } = {}) {
  const file = path.join(dataDir, 'messages.jsonl')
  let text = ''
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const length = Math.min(size, maxBytes)
      const buffer = Buffer.alloc(length)
      fs.readSync(fd, buffer, 0, length, size - length)
      text = buffer.toString('utf8')
    } finally { fs.closeSync(fd) }
  } catch { return [] }
  const seen = new Map()
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0 && seen.size < limit; i--) {
    const line = lines[i]
    if (!line || line[0] !== '{') continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    const data = entry && (entry.data || entry)
    if (!data || typeof data !== 'object') continue
    const name = data.from === 'me' ? data.to : data.from
    if (typeof name !== 'string' || !name || name === 'me' || name === 'filehelper' || name === 'unknown' || name.length > 160) continue
    const isRoom = data.MMIsChatRoom === true || typeof data.sender === 'string'
    const prior = seen.get(name)
    if (!prior) seen.set(name, { name, isRoom })
    else if (isRoom) prior.isRoom = true
  }
  return [...seen.values()]
}

function createUiController({
  dataDir = process.env.WECHAT_BRO_DATA_DIR || path.join(os.homedir(), '.wechat-bro'),
  port = 9231,
  send = request => daemonRequest(port, request),
  agents = loadAgents,
  detect = () => cliTemplates.detectClis(process.env.PATH),
} = {}) {
  dataDir = path.resolve(dataDir)
  const agentDir = path.join(dataDir, 'agents')

  function agentByName(name) {
    requireName(name, 'Agent ')
    const match = agents().find(agent => agent.data.name === name)
    if (!match) throw new Error('找不到 Agent：' + name)
    return match
  }

  function editableAgentPath(agent) {
    const name = agent.data.name
    if (!/^[\p{L}\p{N}_.-]{1,80}$/u.test(name) || name === '.' || name === '..') {
      throw new Error('Agent 名称不能安全地用作文件名')
    }
    // Preserve the actual user's filename (.md and .agent.md both load).
    // Writing a second same-name override gives ambiguous loader precedence.
    const userPath = path.resolve(agent.path)
    const isUser = userPath.startsWith(agentDir + path.sep)
    const target = isUser ? userPath : path.join(agentDir, name + '.agent.md')
    forbidSymlinks(target, dataDir)
    return target
  }

  function getDocFile(req) {
    if (!['rules', 'memory'].includes(req.kind)) throw new Error('不支持的文档类型')
    if (!['global', 'contact'].includes(req.scope)) throw new Error('不支持的文档范围')
    if (req.scope === 'global') return path.join(dataDir, req.kind + '.md')
    const context = requireName(req.context, '联系人或群')
    if (context === 'filehelper' || context === 'me') throw new Error('系统聊天请使用全局设置')
    return path.join(dataDir, 'contacts', sanitizeFsName(context), req.kind + '.md')
  }

  async function handle(req) {
    if (!req || typeof req !== 'object' || Array.isArray(req) || !UI_ACTIONS.has(req.action)) {
      throw new Error('不支持的微信界面操作')
    }
    if (Buffer.byteLength(JSON.stringify(req), 'utf8') > MAX_REQUEST) throw new Error('请求内容过大')

    if (req.action === 'catalog') {
      const [status, contacts, rooms] = await Promise.allSettled([
        send({ cmd: 'status' }),
        send({ cmd: 'contacts' }),
        send({ cmd: 'rooms' }),
      ])
      const loadedAgents = agents()
      const agentList = loadedAgents.map(({ data }) => ({
        name: data.name, type: data.type || 'contact', cli: typeof data.cli === 'string' ? data.cli : null,
      }))
      const contactNames = contacts.status === 'fulfilled' ? extractNameList(contacts.value) : []
      const roomNames = rooms.status === 'fulfilled' ? extractNameList(rooms.value) : []
      const known = new Set([...contactNames, ...roomNames, 'me', 'filehelper'])
      const orchestratorStatus = status.status === 'fulfilled' ? status.value.orchestrator : null
      // Chats WeChat Web has not loaded but that are watched, routed or active.
      const extra = new Map()
      for (const item of recentChats(dataDir)) if (!known.has(item.name)) extra.set(item.name, item)
      for (const { data } of loadedAgents) {
        for (const key of ['contacts', 'contacts-assistant']) {
          const list = Array.isArray(data[key]) ? data[key] : (typeof data[key] === 'string' && data[key] ? [data[key]] : [])
          for (const name of list) {
            if (typeof name === 'string' && !known.has(name) && !extra.has(name)) extra.set(name, { name, isRoom: data.type === 'room' })
          }
        }
      }
      for (const item of (orchestratorStatus && orchestratorStatus.contexts) || []) {
        if (item.context && !known.has(item.context) && !extra.has(item.context)) extra.set(item.context, { name: item.context, isRoom: false })
      }
      const cliStatus = orchestratorStatus && orchestratorStatus.cli
      return {
        orchestrator: status.status === 'fulfilled' && status.value.orchestrator ? {
          contexts: (status.value.orchestrator.contexts || []).map(item => ({
            context: item.context, state: item.state, watching: !!item.watching,
            agent: item.agent || null, mode: item.mode || null,
            cli: item.cli ? { name: item.cli.name, source: item.cli.source, missing: item.cli.missing || [] } : null,
          })),
        } : null,
        statusError: status.status === 'rejected' ? status.reason.message : null,
        daemon: status.status === 'fulfilled' && status.value.daemon ? {
          connected: !!status.value.daemon.connected, healthy: !!status.value.daemon.healthy,
          loggedIn: !!status.value.daemon.loggedIn,
        } : null,
        contacts: contactNames,
        rooms: roomNames,
        unloaded: [...extra.values()],
        cliDefault: cliStatus && cliStatus.default ? {
          name: cliStatus.default.name, source: cliStatus.default.source,
          startHarness: cliStatus.startHarness || null,
        } : null,
        agents: agentList,
      }
    }
    if (req.action === 'control') {
      if (!CONTROL_ACTIONS.has(req.command)) throw new Error('不支持的控制命令')
      const context = requireName(req.context, '联系人或群')
      if (context === 'me' || context === 'filehelper') throw new Error('系统聊天不能在这里管理')
      const command = { cmd: req.command, context }
      if (req.command === 'watch') {
        if (!['maintainer', 'assistant'].includes(req.mode)) throw new Error('关注模式无效')
        command.mode = req.mode
        if (req.agent) {
          const agent = agentByName(req.agent)
          if (agent.data.type === 'orchestrator') throw new Error('总管 Agent 不能用于关注联系人')
          command.agent = agent.data.name
        }
      }
      if (req.command === 'pause' || req.command === 'resident') {
        if (!['on', 'off'].includes(req.state)) throw new Error('开关参数无效')
        command.state = req.state
      }
      return send(command)
    }
    if (req.action === 'agent-read') {
      const agent = agentByName(req.name)
      const actual = path.resolve(agent.path)
      if (actual.startsWith(agentDir + path.sep)) forbidSymlinks(actual, dataDir)
      const { content, revision: rev } = readVersion(actual)
      return { name: agent.data.name, content, revision: rev,
        source: agent.path.startsWith(agentDir + path.sep) ? 'user override' : 'bundled default' }
    }
    if (req.action === 'agent-save') {
      const agent = agentByName(req.name)
      if (typeof req.content !== 'string' || Buffer.byteLength(req.content, 'utf8') > MAX_TEXT) throw new Error('Agent 文件超过 64 KiB')
      const target = editableAgentPath(agent)
      const current = readVersion(agent.path)
      if (req.revision !== current.revision) throw new Error('Agent 在打开后已被修改，请重新读取后再保存')
      const previous = parseFrontmatter(current.content).data
      const next = parseFrontmatter(req.content)
      if (next.data.name !== previous.name || next.data.type !== previous.type) {
        throw new Error('不能在微信界面中修改 Agent 的名称或类型')
      }
      // Harness, cwd, routing and permission-affecting metadata must use the
      // existing, validated orchestration controls or filehelper workflow.
      for (const key of new Set([...Object.keys(previous), ...Object.keys(next.data)])) {
        if (key === 'description') continue
        if (key === 'cli') {
          // An agent may name a CLI template; it must exist (or be removed).
          const value = next.data.cli
          if (value === undefined || value === '') continue
          const { settings } = cliTemplates.readRaw(dataDir)
          if (typeof value !== 'string' || !cliTemplates.lookup(value, settings.templates) || cliTemplates.isLine(value)) {
            throw new Error('cli 必须是已有命令行模板的名称（内置或在「命令行」页命名的）')
          }
          continue
        }
        if (JSON.stringify(previous[key]) !== JSON.stringify(next.data[key])) {
          throw new Error('Agent 字段 ' + key + ' 在这里只读；路由请在「聊天」页调整，命令行请在「命令行」页设置')
        }
      }
      writeAtomic(target, req.content)
      return { name: req.name, revision: revision(req.content), source: 'user override' }
    }
    if (req.action === 'document-read' || req.action === 'document-save') {
      const file = getDocFile(req)
      forbidSymlinks(file, dataDir)
      const existing = readVersion(file)
      if (req.action === 'document-read') return existing
      if (typeof req.content !== 'string' || Buffer.byteLength(req.content, 'utf8') > MAX_TEXT) throw new Error('文档超过 64 KiB')
      if (req.revision !== existing.revision) throw new Error('文档在打开后已被修改，请重新读取后再保存')
      writeAtomic(file, req.content)
      return { revision: revision(req.content) }
    }
    if (req.action === 'cli-read') {
      forbidSymlinks(path.join(dataDir, cliTemplates.FILE_NAME), dataDir)
      const { text, settings } = cliTemplates.readRaw(dataDir)
      return {
        revision: cliTemplates.revision(text),
        default: settings.default,
        contacts: settings.contacts,
        templates: settings.templates,
        detected: detect().map(item => ({ name: item.name, builtin: item.builtin, installed: item.installed, template: item.template })),
        builtins: cliTemplates.BUILTIN_TEMPLATES,
        placeholders: cliTemplates.PLACEHOLDERS,
      }
    }
    if (req.action === 'cli-save') {
      if (!['default', 'contact', 'template'].includes(req.scope)) throw new Error('不支持的范围')
      let context = null
      if (req.scope === 'contact') {
        context = requireName(req.context, '联系人或群')
        if (context === 'me' || context === 'filehelper') throw new Error('文件传输助手使用全局默认命令行')
      }
      if (typeof req.revision !== 'string') throw new Error('请先读取命令行设置')
      forbidSymlinks(path.join(dataDir, cliTemplates.FILE_NAME), dataDir)
      const saved = cliTemplates.saveTemplate(dataDir, {
        scope: req.scope, context, name: typeof req.name === 'string' ? req.name : null,
        template: req.template, expectedRevision: req.revision,
      })
      return { revision: saved.revision, default: saved.settings.default, contacts: saved.settings.contacts, templates: saved.settings.templates }
    }
    throw new Error('不支持的界面操作')
  }
  return { handle: req => handle(req).catch(error => { throw new Error(zhError(error.message)) }) }
}
module.exports = { createUiController, daemonRequest, revision, zhError, recentChats }
