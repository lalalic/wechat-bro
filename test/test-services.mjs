// Service registration and migration, with PM2/serviceman/npx fully faked.
import assert from 'node:assert/strict'
import { main, parse, serviceCommand } from '../skills/wechat-bro/bin/services.mjs'

function world({ services = {}, healthy = true, clis = ['codex'], doctor = true } = {}) {
  const calls = []
  const run = (cmd, args) => {
    const line = [cmd, ...args].join(' ')
    calls.push(line)
    if (cmd === '/bin/sh') { if (clis.some(c => line.endsWith(' ' + c))) return ''; throw new Error('missing') }
    if (line.endsWith('pm2 jlist')) return 'noise\n' + JSON.stringify(Object.entries(services).map(([name, status]) => ({ name, pm2_env: { status } })))
    if (args[1] === 'pm2') {
      const [, , verb, name] = args
      if (verb === 'stop') services[name] = 'stopped'
      if (verb === 'start') services[name] = 'online'
      if (verb === 'delete') delete services[name]
      return ''
    }
    if (cmd === 'serviceman') { services['wechat-bro/' + args[4]] = 'online'; return '' }
    if (line.includes(' doctor ')) { if (!doctor) throw new Error('Profile does not exist'); return '{"ok":true}' }
    if (line.includes(' status ')) return JSON.stringify({ ok: true, data: { daemon: { healthy }, orchestrator: { healthy } } })
    throw new Error('unexpected: ' + line)
  }
  const out = []
  return { services, calls, go: (...argv) => main(argv, { run, sleep: async () => {}, write: x => out.push(JSON.parse(x)) }), out }
}
const legacy = () => ({ 'wechat-bro/daemon': 'online', 'wechat-bro/orchestrator': 'online', other: 'online' })

assert.deepEqual(serviceCommand('work', 'codex'), ['npx', '-y', 'wechat-bro@latest', 'start', '--harness', 'codex', '--profile', 'work'])
for (const bad of [['setup', '--profile', 'daemon'], ['setup', '--profile', 'A'], ['setup', '--harness', 'rm -rf'], ['nope']]) assert.throws(() => parse(bad))

let w = world()
assert.equal(await w.go('setup'), 0)
assert.deepEqual(w.services, { 'wechat-bro/default': 'online' })
assert.equal(await w.go('setup', '--profile', 'work'), 0)
assert.deepEqual(Object.keys(w.services), ['wechat-bro/default', 'wechat-bro/work'])
const before = w.calls.length
await w.go('setup', '--profile', 'work')
assert(!w.calls.slice(before).some(c => c.startsWith('serviceman')), 'setup is idempotent')
await w.go('status')
assert.equal(w.out.at(-1).services.length, 2)

// Migration is explicit, and leaves unrelated services alone.
w = world({ services: legacy() })
await assert.rejects(w.go('setup'), /--replace-legacy/)
assert.deepEqual(w.services, legacy())
assert.equal(await w.go('setup', '--replace-legacy'), 0)
assert.deepEqual(w.services, { other: 'online', 'wechat-bro/default': 'online' })
assert(w.calls.indexOf('npx --yes pm2 stop wechat-bro/orchestrator') < w.calls.indexOf('npx --yes pm2 stop wechat-bro/daemon'))

// A new service that never becomes healthy rolls back to the old pair.
w = world({ services: legacy(), healthy: false })
await assert.rejects(w.go('setup', '--replace-legacy'), /started again/)
assert.deepEqual(w.services, legacy())

// Failed preconditions change nothing. Adding an account ignores the old pair.
w = world({ services: legacy(), doctor: false })
await assert.rejects(w.go('setup', '--replace-legacy'), /does not exist/)
assert.deepEqual(w.services, legacy())
w = world({ services: legacy() })
assert.equal(await w.go('setup', '--profile', 'work'), 0)
assert.deepEqual(w.services, { ...legacy(), 'wechat-bro/work': 'online' })
w = world({ clis: [] })
await assert.rejects(w.go('setup'), /no supported AI CLI/)
console.log('services: one per account, migration and rollback PASSED')
