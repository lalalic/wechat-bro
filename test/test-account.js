'use strict'
// Account selection, isolation between WebHelm Profiles, and port ownership.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const home = fs.mkdtempSync('/tmp/wb-acct-')
process.env.HOME = home
for (const key of ['WECHAT_BRO_PROFILE', 'WECHAT_BRO_DATA_DIR', 'WS_PORT', 'WEBHELM_SOCKET', 'WEBHELM_RUNTIME_DIR', 'WEBHELM_CONFIG_ROOT']) delete process.env[key]
assert.equal(os.homedir(), home)
const a = require('../src/account')
const { resolveEndpoint } = require('../src/cdp')
const base = path.join(home, '.wechat-bro')
const select = (args, env = {}) => { const argv = ['node', 'cli', ...args]; return { ...a.selectAccount(argv, env), argv: argv.slice(2), env } }

async function main() {
  // Existing single-account installs keep their exact locations.
  const d = select(['status'])
  assert.deepEqual([d.name, d.dataDir, d.argv], ['default', base, ['status']])
  assert.equal(d.env.WECHAT_BRO_DATA_DIR, undefined)
  assert.equal(a.webhelmSocket(d.env), path.join(home, '.config/webhelm/runtime/session-node.sock'))
  assert.equal(a.clientPort(d), 9231)

  const w = select(['start', '--profile', 'work', '--harness', 'codex'])
  assert.deepEqual([w.name, w.dataDir, w.argv], ['work', path.join(base, 'profiles/work'), ['start', '--harness', 'codex']])
  assert.equal(a.webhelmSocket(w.env), path.join(home, '.config/webhelm/profiles/work/runtime/session-node.sock'))
  assert.deepEqual(select(['--profile=work', 'rooms']).argv, ['rooms'])

  // Message text is data, never an option.
  const text = select(['send-text', '--to', 'A', '--content', '--profile=work'])
  assert.equal(text.name, 'default')
  assert.equal(text.argv.at(-1), '--profile=work')

  for (const bad of ['../x', 'Work', '', 'a/b', '1a']) assert.throws(() => select(['--profile', bad]), /Profile name/)
  assert.throws(() => select(['--profile']), /Profile name/)
  // The AI worker launcher pins --profile, so a worker cannot pick another account.
  assert.throws(() => select(['--profile', 'work', 'send-text', '--profile', 'home']), /only once/)

  // Switching account inside an inherited environment drops the old locations.
  const sw = select(['--profile', 'home'], { WECHAT_BRO_PROFILE: 'work', WECHAT_BRO_DATA_DIR: w.dataDir, WS_PORT: '9232' })
  assert.equal(sw.dataDir, path.join(base, 'profiles/home'))
  assert.equal(sw.env.WS_PORT, undefined)
  assert.throws(() => a.webhelmSocket({ WECHAT_BRO_PROFILE: 'work', WEBHELM_RUNTIME_DIR: '/x' }), /cannot be combined/)

  // Ports: a stable, distinct one per account.
  assert.throws(() => a.clientPort(w), /never been started/)
  const free = async () => true
  assert.equal(await a.serverPort(w, null, free), 9232)
  a.savePort(w, 9232)
  assert.equal(await a.serverPort(sw, null, free), 9233)
  assert.equal(await a.serverPort(w, null, free), 9232)
  assert.equal(a.clientPort(w), 9232)
  assert.equal(await a.serverPort(sw, null, async p => p !== 9233), 9234)
  assert.equal(a.clientPort(w, '9400'), 9400)

  // Never attach to another account's Chrome.
  const ping = profile => async () => ({ ok: true, version: '3.0.44', profile, chrome_guard: { status: 'healthy' }, managed_chrome: { endpoint: 'http://127.0.0.1:1' } })
  await assert.rejects(resolveEndpoint({ request: ping('default'), env: { WECHAT_BRO_PROFILE: 'work' } }), /expected Profile work/)
  await assert.rejects(resolveEndpoint({ request: ping('work'), env: {} }), /expected Profile default/)
  assert.ok(await resolveEndpoint({ request: ping('work'), env: { WECHAT_BRO_PROFILE: 'work' } }))

  // A missing Profile is reported, never created; an existing one is started.
  let started = 0
  process.env.WECHAT_BRO_PROFILE = 'work'
  await assert.rejects(a.ensureProfile('work', { start: async () => { started++ } }), /does not exist/)
  assert.equal(started, 0)
  assert(!fs.existsSync(path.join(home, '.config/webhelm')))
  const runtime = path.join(home, '.config/webhelm/profiles/work/runtime')
  fs.mkdirSync(runtime, { recursive: true })
  const server = require('node:net').createServer()
  await a.ensureProfile('work', { start: () => { started++; return new Promise(r => server.listen(path.join(runtime, 'session-node.sock'), r)) } })
  await a.ensureProfile('work', { start: async () => { started++ } })
  assert.equal(started, 1)
  server.close()
  console.log('account: selection, isolation, ports and Profile startup PASSED')
}
main().catch(e => { console.error(e.stack); process.exitCode = 1 }).finally(() => fs.rmSync(home, { recursive: true, force: true }))
