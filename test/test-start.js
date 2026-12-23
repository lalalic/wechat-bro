'use strict'
/**
 * `wechat-bro start` end to end: the real CLI process against a fake WebHelm
 * Runtime (IPC socket) and a fake Chrome (CDP). Two accounts run side by side.
 * No browser, no WeChat, no real AI.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { spawn } = require('node:child_process')
const WebSocket = require('ws')

const CLI = path.join(__dirname, '../src/cli.js')
const home = fs.mkdtempSync('/tmp/wb-start-')
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error('timed out: ' + what)
    await sleep(50)
  }
}

async function fakeWebhelm(profile) {
  const dir = path.join(home, '.config/webhelm', profile === 'default' ? '' : 'profiles/' + profile, 'runtime')
  fs.mkdirSync(dir, { recursive: true })
  const f = { ops: [], sent: [], navigations: 0, sessions: new Map(), n: 0, client: null, mounts: 0, missed: [], failOpen: 0 }
  const chrome = new WebSocket.Server({ host: '127.0.0.1', port: 0 })
  await new Promise(r => chrome.once('listening', r))
  let url = 'about:blank'
  chrome.on('connection', ws => {
    f.client = ws
    ws.on('message', raw => {
      const { id, method, params } = JSON.parse(raw)
      const reply = result => ws.send(JSON.stringify({ id, result }))
      if (method === 'Page.getFrameTree') return reply({ frameTree: { frame: { url } } })
      if (method === 'Page.navigate') {
        f.navigations++; url = params.url + '/'
        reply({ loaderId: 'L' + f.navigations })
        return ws.send(JSON.stringify({ method: 'Page.domContentEventFired', params: {} }))
      }
      if (method !== 'Runtime.evaluate') return reply({})
      const e = params.expression
      let value = true
      if (e.includes('attachShadow')) f.mounts++
      else if (e.includes('_log.rows.slice()')) value = f.missed.splice(0)
      else if (e.includes('getAccount()')) value = { loggedIn: true, contactsReady: true, initState: true, account: { NickName: profile } }
      else if (e.includes('pageReady:')) value = { url, pageReady: true, isLogin: true, userName: '@' + profile, bridgeLogin: true, contactsReady: true }
      else if (e.includes('WB.send(to, content, true)')) f.sent.push(e.slice(e.lastIndexOf(')(') + 2, -1))
      else if (e.includes('getContact')) value = { name: 'Alice', isRoomContact: false }
      reply({ result: { value } })
    })
  })
  const handle = req => {
    f.ops.push(req.op)
    if (req.op === 'ping') return { ok: true, version: '3.0.44', profile, chrome_guard: { status: 'healthy' }, managed_chrome: { endpoint: 'http://127.0.0.1:' + chrome.address().port, profile_dir: '/fake/' + profile } }
    if (req.op === 'start') {
      if (f.failOpen-- > 0) throw new Error('temporary failure')
      const s = { session_id: 's' + ++f.n, target_id: 't' + f.n, workspace: 'WeChat' }; f.sessions.set(s.session_id, s); url = req.url; return s
    }
    if (req.op === 'list') return { sessions: [...f.sessions.values()] }
    if (req.op === 'heartbeat') { if (!f.sessions.has(req.session_id)) throw new Error('unknown session_id: ' + req.session_id); return { session_id: req.session_id, alive: true } }
    if (req.op === 'workspace-delete') { f.sessions.clear(); return { deleted: true } }
    return { ok: true }
  }
  const ipc = net.createServer(socket => socket.on('data', data => {
    let result
    try { result = handle(JSON.parse(data)) } catch (error) { result = { error: error.message } }
    socket.write(JSON.stringify(result) + '\n')
  }))
  await new Promise(r => ipc.listen(path.join(dir, 'session-node.sock'), r))
  f.event = (event, data) => f.client.send(JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__wb_sendToWebHelm', payload: f.row(event, data) } }))
  let row = 0
  f.row = (event, data) => JSON.stringify({ epoch: 'e', id: ++row, args: [event, data] })
  f.close = () => { ipc.close(); for (const c of chrome.clients) c.terminate(); chrome.close() }
  return f
}

const env = { PATH: process.env.PATH, HOME: home }
const children = []
function start(profile, port) {
  const child = spawn(process.execPath, [CLI, 'start', '--profile', profile, '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.out = ''; child.err = ''
  child.stdout.on('data', d => { child.out += d }); child.stderr.on('data', d => { child.err += d })
  child.done = new Promise(r => child.on('exit', code => { child.code = code; r(code) }))
  children.push(child)
  return child
}
function cli(...args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', d => { out += d }); child.stderr.on('data', d => { err += d })
    child.on('exit', code => { let json = null; try { json = JSON.parse(out) } catch {} resolve({ code, json, err }) })
  })
}
async function freePort() {
  const s = net.createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const { port } = s.address()
  await new Promise(r => s.close(r))
  return port
}
function agent(dir, contact, out) {
  fs.mkdirSync(path.join(dir, 'agents'), { recursive: true })
  // The "AI" replies through the worker CLI on PATH, exactly like a real one.
  fs.writeFileSync(path.join(dir, 'agents/t.md'), `---\nname: t\ntype: contact\ncontacts: [${contact}]\nharness: cat {task} > ${out}; wechat-bro send-text --to {contact} --content pong; echo '{"status":"addressed"}'\n---\ntest\n`)
}

async function main() {
  const a = await fakeWebhelm('default'), b = await fakeWebhelm('work')
  const pa = await freePort(), pb = await freePort()
  const da = path.join(home, '.wechat-bro'), db = path.join(da, 'profiles/work')
  agent(da, 'Alice', path.join(home, 'a.task')); agent(db, 'Alice', path.join(home, 'b.task'))
  const ca = start('default', pa), cb = start('work', pb)
  // SAFETY: always name the default account's test port. Its fallback is 9231,
  // where the developer's real WeChat daemon may be listening.
  const def = ['--port', String(pa)]
  const ready = async (args = def) => { const r = await cli('status', ...args); return r.json?.ok && r.json.data.daemon.healthy && r.json.data.orchestrator.healthy ? r.json.data : null }
  // A named account needs no port: clients use its saved one.
  const sa = await until(() => ready(), 'default ready'), sb = await until(() => ready(['--profile', 'work']), 'work ready')
  assert.equal(sa.daemon.account.NickName, 'default')
  assert.equal(sb.daemon.account.NickName, 'work')
  assert.equal(sa.orchestrator.version, sa.daemon.version)

  // The port rejects web pages and is not reachable from the network.
  const refused = await new Promise(r => { const ws = new WebSocket('ws://127.0.0.1:' + pa, { origin: 'https://evil.example' }); ws.on('open', () => r(false)); ws.on('error', () => r(true)) })
  assert(refused, 'browser origins must be refused')
  const lan = Object.values(require('node:os').networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)
  if (lan) assert(await new Promise(r => { const s = net.connect(pa, lan.address); s.on('connect', () => { s.destroy(); r(false) }); s.on('error', () => r(true)) }), 'LAN must be refused')

  // The same contact name in both accounts stays in its own account.
  const now = () => Math.floor(Date.now() / 1000) + 5
  const text = (id, content) => ({ MsgType: 1, MsgId: id, from: 'Alice', to: 'me', Content: content, CreateTime: now(), ts: now() })
  b.event('message:text', text('1', 'for work'))
  await until(() => b.sent.length === 1, 'work reply')
  assert.equal(b.sent[0], '"Alice","pong"')
  assert.equal(a.sent.length, 0, 'the other account must not send')
  const task = fs.readFileSync(path.join(home, 'b.task'), 'utf8')
  assert(task.includes('account "work"') && task.includes(db) && task.includes('for work'))
  assert(!fs.existsSync(path.join(home, 'a.task')))
  a.event('message:text', text('2', 'for default'))
  await until(() => a.sent.length === 1, 'default reply')
  assert(!ca.out.includes('for default'), 'chats must not go to the service log')

  // Lost connection, live Session: same tab, no reload, nothing missed or doubled.
  const before = { nav: a.navigations, n: a.n, mounts: a.mounts }
  const seen = a.row('message:text', text('3', 'seen'))
  a.client.send(JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__wb_sendToWebHelm', payload: seen } }))
  await until(() => a.sent.length === 2, 'reply 2')
  a.missed = [seen, a.row('message:text', text('4', 'while away'))]
  a.client.terminate()
  await until(() => a.sent.length === 3, 'missed message answered')
  await until(() => a.mounts === before.mounts + 1, 'panel remounted')
  await until(() => ready(), 'healthy after reattach')
  await sleep(500)
  assert.equal(a.sent.length, 3, 'a message seen before the drop must not be answered twice')
  assert.deepEqual([a.navigations, a.n], [before.nav, before.n], 'the tab must be kept')
  assert(!a.ops.includes('workspace-delete'))
  assert.match(ca.err, /Reattached to the existing WeChat tab/)

  // Session gone: replace the tab, surviving one failed attempt.
  a.sessions.clear(); a.failOpen = 1
  a.client.terminate()
  await until(() => a.navigations === before.nav + 1, 'replacement tab')
  await until(() => ready(), 'healthy after replacement')
  assert.equal(b.navigations, 1, 'the other account is untouched')

  // Stopping one account releases its tab and leaves the other running.
  cb.kill('SIGTERM')
  assert.equal(await cb.done, 0)
  assert.equal(b.sessions.size, 0)
  assert(await ready(), 'default still healthy')
  assert.equal((await cli('exit', ...def)).json.ok, true)
  assert.equal(await ca.done, 0)
  assert.equal(a.sessions.size, 0)
  a.close(); b.close()
  console.log('start: single process, two isolated accounts, reattach and recovery PASSED')
}
main().catch(e => { console.error(e.stack); for (const c of children) console.error('--- child', c.err.slice(-2500)); process.exitCode = 1 })
  .finally(() => { for (const c of children) if (c.code === undefined) c.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); setTimeout(() => process.exit(), 200) })
