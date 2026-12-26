'use strict'

/**
 * `wechat-bro cli …` — manage CLI templates from the terminal (for agents and
 * scripts). Local only: it edits <data dir>/cli-templates.json directly, so it
 * works whether or not the service is running, and changes apply to the next
 * message. Every subcommand prints one JSON line: {ok, data} or {ok:false, error}.
 *
 *   wechat-bro cli [list]                      settings, built-ins, detected CLIs
 *   wechat-bro cli detect                      CLIs found on PATH
 *   wechat-bro cli resolve <chat> [--agent-cli <name>] [--harness <name|line>]
 *                                              what a chat would run
 *   wechat-bro cli define <name> <template>    add or replace a named template
 *   wechat-bro cli remove <name>               delete a named template (refused while in use)
 *   wechat-bro cli set-default <name|template> set the global default
 *   wechat-bro cli clear-default               remove the global default
 *   wechat-bro cli set <chat> <name|template>  set one chat's CLI
 *   wechat-bro cli unset <chat>                remove one chat's CLI
 *
 * A template is ONE argument: quote it, e.g.
 *   wechat-bro cli define claude-fast 'claude -p --model haiku < {task}'
 * Add `--profile <name>` for another WeChat account, as for other commands.
 */

const path = require('path')
const t = require('./cli-templates')

const VALUE_FLAGS = new Set(['--profile', '--port', '--agent-cli', '--harness'])

function split(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (VALUE_FLAGS.has(arg)) { flags[arg.slice(2)] = argv[i + 1]; i++ }
    else if (arg.startsWith('--')) flags[arg.slice(2)] = true
    else positional.push(arg)
  }
  return { positional, flags }
}

function summary(dataDir, envPath) {
  const { settings } = t.readRaw(dataDir)
  return {
    file: path.join(dataDir, t.FILE_NAME),
    order: ['contacts[<chat>]', 'agent md cli:', 'default', 'start --harness / agent md harness:', 'pi'],
    default: settings.default,
    contacts: settings.contacts,
    templates: settings.templates,
    builtins: t.BUILTIN_TEMPLATES,
    placeholders: t.PLACEHOLDERS.map(p => p.key),
    detected: t.detectClis(envPath).map(item => ({ name: item.name, builtin: item.builtin, installed: item.installed, template: item.template })),
  }
}

function need(value, usage) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('usage: wechat-bro cli ' + usage)
  return value
}

function runCliCommand(argv, { dataDir, envPath = process.env.PATH } = {}) {
  const { positional, flags } = split(argv)
  const [sub = 'list', ...rest] = positional
  switch (sub) {
    case 'list':
      return summary(dataDir, envPath)
    case 'detect':
      return summary(dataDir, envPath).detected
    case 'resolve': {
      const chat = need(rest[0], 'resolve <chat> [--agent-cli <name>] [--harness <name|line>]')
      const r = t.resolveTemplate({ dataDir, contact: chat, agentCli: flags['agent-cli'] || null, agentHarness: flags.harness || null })
      return { chat, name: t.displayName(r), source: r.source, value: r.value, template: r.template, missing: r.missing }
    }
    case 'define': {
      const name = need(rest[0], "define <name> '<template>'")
      const line = need(rest.slice(1).join(' '), "define <name> '<template>'")
      return t.saveTemplate(dataDir, { scope: 'template', name, template: line }).settings
    }
    case 'remove':
      return t.saveTemplate(dataDir, { scope: 'template', name: need(rest[0], 'remove <name>'), template: null }).settings
    case 'set-default':
      return t.saveTemplate(dataDir, { scope: 'default', template: need(rest.join(' '), "set-default <name|'template'>") }).settings
    case 'clear-default':
      return t.saveTemplate(dataDir, { scope: 'default', template: null }).settings
    case 'set': {
      const chat = need(rest[0], "set <chat> <name|'template'>")
      if (chat === 'filehelper' || chat === 'me') throw new Error('filehelper uses the global default (set-default)')
      return t.saveTemplate(dataDir, { scope: 'contact', context: chat, template: need(rest.slice(1).join(' '), "set <chat> <name|'template'>") }).settings
    }
    case 'unset':
      return t.saveTemplate(dataDir, { scope: 'contact', context: need(rest[0], 'unset <chat>'), template: null }).settings
    default:
      throw new Error('unknown cli subcommand: ' + sub + ' (list, detect, resolve, define, remove, set-default, clear-default, set, unset)')
  }
}

module.exports = { runCliCommand }
