'use strict'

/**
 * One WeChat account = one WebHelm Profile = one data directory = one port.
 *
 *   default  ~/.config/webhelm/runtime                 ~/.wechat-bro                  9231
 *   NAME     ~/.config/webhelm/profiles/NAME/runtime   ~/.wechat-bro/profiles/NAME    9232+
 *
 * selectAccount() must run before any module that reads WECHAT_BRO_DATA_DIR at
 * load time. It publishes the selection through the environment so in-process
 * modules and AI workers all resolve the same account.
 *
 * WebHelm Profiles are created by the user (Extension > Advance > Profiles).
 * wechat-bro never creates, renames or deletes one.
 */

const fs = require('fs')
const net = require('net')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')

const DEFAULT_PROFILE = 'default'
const DEFAULT_PORT = 9231
const PORT_FILE = 'port'

function profileName(name) {
  // Same contract as WebHelm profile-selection.mjs.
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,19}$/.test(name)) {
    throw new Error('Profile name must be 1-20 lowercase letters, digits or hyphens, starting with a letter')
  }
  return name
}

function baseDir() { return path.join(os.homedir(), '.wechat-bro') }

function accountDataDir(name) {
  return name === DEFAULT_PROFILE ? baseDir() : path.join(baseDir(), 'profiles', profileName(name))
}

function webhelmConfigRoot(env = process.env) {
  return path.resolve(env.WEBHELM_CONFIG_ROOT || path.join(os.homedir(), '.config/webhelm'))
}

function webhelmConfigDir(name, env = process.env) {
  const root = webhelmConfigRoot(env)
  return name === DEFAULT_PROFILE ? root : path.join(root, 'profiles', profileName(name))
}

function currentProfile(env = process.env) { return profileName(env.WECHAT_BRO_PROFILE || DEFAULT_PROFILE) }

function webhelmSocket(env = process.env) {
  const name = currentProfile(env)
  if (name !== DEFAULT_PROFILE && (env.WEBHELM_SOCKET || env.WEBHELM_RUNTIME_DIR)) {
    // An override would silently attach this account to another Chrome.
    throw new Error('WEBHELM_SOCKET / WEBHELM_RUNTIME_DIR cannot be combined with a named Profile')
  }
  return env.WEBHELM_SOCKET || path.join(
    env.WEBHELM_RUNTIME_DIR || path.join(webhelmConfigDir(name, env), 'runtime'), 'session-node.sock')
}

function readPort(dir) {
  try {
    const port = Number(fs.readFileSync(path.join(dir, PORT_FILE), 'utf8').trim())
    return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null
  } catch { return null }
}

/** Strip --profile from argv and publish the account through env. */
function selectAccount(argv = process.argv, env = process.env) {
  let flag
  // Global options precede command data. Never reinterpret a flag's VALUE
  // (e.g. --content "--profile") as an account switch.
  const VALUE_FLAGS = new Set(['--content', '--prompt', '--to', '--name', '--path', '--filename', '--key', '--value', '--context', '--agent', '--harness'])
  for (let i = 2; i < argv.length;) {
    if (VALUE_FLAGS.has(argv[i])) { i += 2; continue }
    const inline = argv[i].startsWith('--profile=')
    if (argv[i] !== '--profile' && !inline) { i++; continue }
    if (flag !== undefined) throw new Error('Specify --profile only once')
    flag = profileName(inline ? argv[i].slice('--profile='.length) : argv[i + 1])
    argv.splice(i, inline ? 1 : 2)
  }
  const inherited = env.WECHAT_BRO_PROFILE
  if (flag !== undefined && inherited && flag !== inherited) {
    // The shell belongs to another account: drop its derived locations.
    delete env.WECHAT_BRO_DATA_DIR
    delete env.WS_PORT
  }
  const name = profileName(flag || inherited || DEFAULT_PROFILE)
  env.WECHAT_BRO_PROFILE = name
  if (!env.WECHAT_BRO_DATA_DIR && name !== DEFAULT_PROFILE) env.WECHAT_BRO_DATA_DIR = accountDataDir(name)
  const dataDir = env.WECHAT_BRO_DATA_DIR || accountDataDir(name)
  return { name, dataDir }
}

function portFree(port) {
  return new Promise(resolve => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen({ port, host: '127.0.0.1' }, () => server.close(() => resolve(true)))
  })
}

/** Port for client commands: explicit, else the account's saved port. */
function clientPort(account, explicit) {
  const saved = readPort(account.dataDir)
  const port = Number(explicit || saved || (account.name === DEFAULT_PROFILE ? DEFAULT_PORT : 0))
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`account ${account.name} has never been started - run: wechat-bro start --profile ${account.name}`)
  }
  return port
}

/** Port for a server. A named account keeps the first one it is given. */
async function serverPort(account, explicit, isFree = portFree) {
  let port = Number(explicit || readPort(account.dataDir) || (account.name === DEFAULT_PROFILE ? DEFAULT_PORT : 0))
  if (!port) {
    const dir = path.join(baseDir(), 'profiles')
    let names = []
    try { names = fs.readdirSync(dir) } catch {}
    const taken = new Set([DEFAULT_PORT, readPort(baseDir()), ...names.map(n => readPort(path.join(dir, n)))])
    for (port = DEFAULT_PORT + 1; port < DEFAULT_PORT + 200; port++) {
      if (!taken.has(port) && await isFree(port)) break
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid port: ' + explicit)
  return port
}

/** Call only once the port is bound, so the file never names a stranger's port. */
function savePort(account, port) {
  fs.mkdirSync(account.dataDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(account.dataDir, PORT_FILE), port + '\n', { mode: 0o600 })
}

function socketAlive(file) {
  return new Promise(resolve => {
    const socket = net.createConnection(file)
    const done = ok => { clearTimeout(timer); socket.destroy(); resolve(ok) }
    const timer = setTimeout(() => done(false), 2000)
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

function startWebhelmProfile(name) {
  const local = path.join(os.homedir(), '.local/bin/webhelm')
  const command = fs.existsSync(local) ? local : 'webhelm'
  const env = { ...process.env }
  delete env.WEBHELM_PROFILE
  return new Promise((resolve, reject) => {
    execFile(command, ['profile', 'start', name], { env, timeout: 90000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim().split('\n').pop()))
      else resolve()
    })
  })
}

/** Named Profiles may be stopped. Start an EXISTING one; never create it. */
async function ensureProfile(name = currentProfile(), { start = startWebhelmProfile } = {}) {
  if (name === DEFAULT_PROFILE) return
  if (!fs.existsSync(webhelmConfigDir(name))) {
    throw new Error(`WebHelm Profile "${name}" does not exist. Create it in the WebHelm Extension: Advance > Profiles`)
  }
  const socket = webhelmSocket()
  if (await socketAlive(socket)) return
  try { await start(name) } catch (error) {
    throw new Error(`could not start WebHelm Profile "${name}": ${error.message}`)
  }
  for (let i = 0; i < 40; i++) {
    if (await socketAlive(socket)) return
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`WebHelm Profile "${name}" did not become ready`)
}

module.exports = {
  DEFAULT_PROFILE, DEFAULT_PORT, profileName, accountDataDir, webhelmConfigDir, webhelmSocket,
  currentProfile, selectAccount, clientPort, serverPort, savePort, readPort, ensureProfile,
}
