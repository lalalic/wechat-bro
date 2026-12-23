#!/usr/bin/env node
/**
 * One PM2 service per WeChat account: wechat-bro/<profile>.
 *
 *   services.mjs setup  [--profile NAME] [--harness NAME] [--replace-legacy]
 *   services.mjs status [--profile NAME]      (all accounts when omitted)
 *   services.mjs doctor [--profile NAME]
 */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SKILL = 'wechat-bro'
export const LEGACY = ['wechat-bro/daemon', 'wechat-bro/orchestrator']
const HARNESSES = ['codex', 'claude', 'copilot', 'pi']
const usage = 'usage: services.mjs setup|status|doctor [--profile NAME] [--harness NAME] [--replace-legacy]'

export function parse(argv) {
  const [action = 'status', ...rest] = argv
  if (!['setup', 'status', 'doctor'].includes(action)) throw new Error(usage)
  const options = { action }
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--replace-legacy') options.replaceLegacy = true
    else if (['--profile', '--harness'].includes(rest[i]) && rest[i + 1] && !rest[i + 1].startsWith('--')) options[rest[i].slice(2)] = rest[++i]
    else throw new Error(usage)
  }
  if (options.profile !== undefined && (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(options.profile) || options.profile.length > 20)) {
    throw new Error('Profile must be 1-20 lowercase letters, digits or single hyphens, starting with a letter')
  }
  if (LEGACY.includes(`${SKILL}/${options.profile}`)) throw new Error('Profile name is reserved by an older service: ' + options.profile)
  if (options.harness && !HARNESSES.includes(options.harness)) throw new Error('--harness must be one of: ' + HARNESSES.join(', '))
  return options
}

export function serviceCommand(profile, harness) {
  return ['npx', '-y', 'wechat-bro@latest', 'start', '--harness', harness, '--profile', profile]
}

const defaultRun = (cmd, args) => {
  const p = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120000 })
  if (p.error) throw p.error
  if (p.status !== 0) throw new Error(cmd + ' failed: ' + String(p.stderr || p.stdout).trim().slice(0, 300))
  return p.stdout
}
const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export async function main(argv, { run = defaultRun, sleep = defaultSleep, write = console.log } = {}) {
  const options = parse(argv)
  const pm2 = (...args) => run('npx', ['--yes', 'pm2', ...args])
  const list = () => {
    const out = pm2('jlist')
    return JSON.parse(out.slice(out.indexOf('[')))
  }
  const has = command => { try { run('/bin/sh', ['-c', 'command -v ' + command]); return true } catch { return false } }
  const profile = options.profile || 'default'
  const id = `${SKILL}/${profile}`
  const state = p => p?.pm2_env?.status || 'missing'

  if (options.action === 'setup') {
    const processes = list()
    const legacy = profile === 'default' ? processes.filter(p => LEGACY.includes(p.name)) : []
    if (!processes.some(p => p.name === id)) {
      if (legacy.length && !options.replaceLegacy) {
        throw new Error('the older two-service setup is installed (' + legacy.map(p => p.name).join(', ') +
          '). Re-run with --replace-legacy to replace it; WeChat Web reopens once')
      }
      const harness = options.harness || HARNESSES.find(has)
      if (!harness) throw new Error('no supported AI CLI found; install one of: ' + HARNESSES.join(', '))
      // Checks WebHelm and that the named Profile exists, before touching services.
      run('npx', ['-y', 'wechat-bro@latest', 'doctor', '--profile', profile])

      const running = legacy.filter(p => state(p) === 'online').map(p => p.name)
      try {
        // Orchestrator first, so it does not react to the daemon going away.
        for (const name of [...running].reverse()) pm2('stop', name)
        run('serviceman', ['define', '--skill', SKILL, '--service', profile, '--apply', '--', ...serviceCommand(profile, harness)])
        await waitReady()
      } catch (error) {
        try { if (list().some(p => p.name === id)) pm2('delete', id) } catch {}
        for (const name of running) { try { pm2('start', name) } catch {} }
        throw new Error(error.message + (running.length ? ' (older services were started again)' : ''))
      }
      for (const p of legacy) pm2('delete', p.name)
      pm2('save')
    }
  }

  async function waitReady() {
    let last = 'no answer'
    for (let i = 0; i < 60; i++) {
      await sleep(2000)
      if (state(list().find(p => p.name === id)) === 'errored') throw new Error(id + ' failed to start; see: serviceman logs --skill wechat-bro --service ' + profile)
      try {
        const reply = JSON.parse(run('npx', ['-y', 'wechat-bro@latest', 'status', '--profile', profile]))
        if (reply.ok && reply.data?.daemon?.healthy && reply.data?.orchestrator?.healthy) return
        last = reply.error || 'unhealthy'
      } catch (error) { last = error.message }
    }
    throw new Error(id + ' did not become ready: ' + last)
  }

  const now = list()
  const names = options.profile || options.action === 'setup' ? [id]
    : now.map(p => p.name).filter(name => name.startsWith(SKILL + '/'))
  const report = (names.length ? names : [id]).map(name => {
    const live = now.find(p => p.name === name)
    return { service: name, state: state(live), registered: !!live, ...(LEGACY.includes(name) ? { legacy: true } : {}) }
  })
  write(JSON.stringify({ skill: SKILL, services: report }, null, 2))
  return report.some(x => x.state !== 'online') ? 2 : 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code })
    .catch(error => { console.error(error.message); process.exitCode = 2 })
}
