'use strict'
// CLI templates: global default + per-chat override, resolution order,
// validation, save/revision, PATH detection, and a real dispatch that runs
// the per-chat template instead of the agent's harness. Offline.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-cli-templates-'))
process.env.WECHAT_BRO_DATA_DIR = tmp
const t = require('../src/cli-templates')
const m = require('../src/orchestrator')
const { createUiController } = require('../src/ui-control')

;(async () => {
  try {
    // No file: exactly the old behaviour (agent harness, else pi).
    let r = t.resolveTemplate({ dataDir: tmp, contact: 'Alice', agentHarness: 'codex' })
    assert.equal(r.source, 'agent'); assert.equal(r.builtin, 'codex'); assert.equal(r.template, t.BUILTIN_TEMPLATES.codex)
    r = t.resolveTemplate({ dataDir: tmp, contact: 'Alice' })
    assert.equal(r.source, 'builtin'); assert.equal(r.builtin, 'pi')
    assert.equal(m.HARNESS_TEMPLATES, t.BUILTIN_TEMPLATES, 'orchestrator re-exports the same built-ins')

    // Global default beats the agent harness (as --harness did).
    let saved = t.saveTemplate(tmp, { scope: 'default', template: 'claude', expectedRevision: t.revision('') })
    r = t.resolveTemplate({ dataDir: tmp, contact: 'Alice', agentHarness: 'codex' })
    assert.equal(r.source, 'default'); assert.equal(r.builtin, 'claude')
    r = t.resolveTemplate({ dataDir: tmp, contact: null, agentHarness: 'codex' })
    assert.equal(r.builtin, 'claude', 'filehelper/orchestrator takes the global default')

    // Per-chat override beats the default; custom lines pass through.
    saved = t.saveTemplate(tmp, { scope: 'contact', context: 'Alice', template: 'dsh run {task-path}', expectedRevision: saved.revision })
    r = t.resolveTemplate({ dataDir: tmp, contact: 'Alice', agentHarness: 'codex' })
    assert.equal(r.source, 'contact'); assert.equal(r.builtin, null); assert.equal(r.template, 'dsh run {task-path}')
    assert.equal(t.isCodex(r), false)
    assert.equal(t.resolveTemplate({ dataDir: tmp, contact: 'Bob', agentHarness: 'codex' }).builtin, 'claude')

    // Validation and revision guard.
    assert.throws(() => t.saveTemplate(tmp, { scope: 'default', template: 'echo hi' }), /\{task\}/)
    assert.throws(() => t.saveTemplate(tmp, { scope: 'default', template: 'a {task}\nb' }), /一行/)
    assert.throws(() => t.saveTemplate(tmp, { scope: 'default', template: 'x {task}'.repeat(600) }), /4096/)
    assert.throws(() => t.saveTemplate(tmp, { scope: 'default', template: 'pi', expectedRevision: 'stale' }), /已被修改/)
    assert.throws(() => t.saveTemplate(tmp, { scope: 'weird', template: 'pi' }), /范围/)

    // Clearing removes the entry; an empty file means "not set".
    saved = t.saveTemplate(tmp, { scope: 'contact', context: 'Alice', template: '', expectedRevision: saved.revision })
    assert.deepEqual(saved.settings.contacts, {})
    saved = t.saveTemplate(tmp, { scope: 'default', template: null, expectedRevision: saved.revision })
    assert.equal(t.resolveTemplate({ dataDir: tmp, contact: 'Alice', agentHarness: 'codex' }).source, 'agent')
    fs.writeFileSync(path.join(tmp, t.FILE_NAME), '{not json')
    assert.equal(t.resolveTemplate({ dataDir: tmp, contact: 'Alice', agentHarness: 'codex' }).source, 'agent', 'broken file is ignored')
    fs.rmSync(path.join(tmp, t.FILE_NAME))

    // Detection on a fake PATH.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-cli-bin-'))
    for (const name of ['codex', 'dsh', 'npx']) { fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n'); fs.chmodSync(path.join(bin, name), 0o755) }
    fs.writeFileSync(path.join(bin, 'claude'), 'not executable')
    const found = Object.fromEntries(t.detectClis(bin).map(item => [item.name, item]))
    assert.equal(found.codex.installed, true); assert.equal(found.codex.builtin, true)
    assert.equal(found.claude.installed, false, 'non-executable file is not installed')
    assert.equal(found.pi.installed, true, 'pi counts via npx')
    assert.equal(found.copilot.installed, false)
    assert.equal(found.dsh.builtin, false); assert.match(found.dsh.template, /\{task-path\}/)
    assert.equal(found.gemini, undefined, 'unknown CLIs only listed when installed')
    fs.rmSync(bin, { recursive: true, force: true })

    // UI controller: read, save default + contact, refuse system chats.
    const ui = createUiController({ dataDir: tmp, send: async () => ({}), agents: () => [], detect: () => t.detectClis('') })
    let state = await ui.handle({ action: 'cli-read' })
    assert.equal(state.default, null); assert.deepEqual(state.contacts, {})
    assert.ok(state.placeholders.some(p => p.key === '{task-path}'))
    state = await ui.handle({ action: 'cli-save', scope: 'default', template: 'codex', revision: state.revision })
    state = await ui.handle({ action: 'cli-save', scope: 'contact', context: 'Alice', template: 'claude', revision: state.revision })
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, t.FILE_NAME), 'utf8')), { default: 'codex', contacts: { Alice: 'claude' } })
    await assert.rejects(ui.handle({ action: 'cli-save', scope: 'contact', context: 'filehelper', template: 'pi', revision: state.revision }), /全局默认/)
    await assert.rejects(ui.handle({ action: 'cli-save', scope: 'default', template: 'pi', revision: 'old' }), /已被修改/)
    fs.rmSync(path.join(tmp, t.FILE_NAME))

    // Real dispatch: the per-chat template runs, not the agent's harness.
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-cli-work-'))
    const marker = path.join(work, 'ran.txt')
    const agentMd = path.join(work, 'agent.md')
    fs.writeFileSync(agentMd, '---\nname: wechat-cli\ntype: contact\n---\nbody')
    const agent = () => ({ path: agentMd, data: { name: 'wechat-cli', type: 'contact', cwd: work,
      harness: `printf agent > ${marker} # {task}` } })
    const dispatch = m.makeDispatcher({ wsSend: async () => {}, onEscalation: () => {} })
    await dispatch(agent(), { from: 'Alice', content: 'hi' }, '', {}, 'Alice')
    assert.equal(fs.readFileSync(marker, 'utf8'), 'agent', 'no file: agent harness runs')
    t.saveTemplate(tmp, { scope: 'contact', context: 'Alice',
      template: `sh -c 'printf "%s" "$1" > ${marker}' x {contact} # {task}` })
    await dispatch(agent(), { from: 'Alice', content: 'hi' }, '', {}, 'Alice')
    assert.equal(fs.readFileSync(marker, 'utf8'), 'Alice', 'per-chat template runs with {contact} filled in')
    fs.rmSync(work, { recursive: true, force: true })

    console.log('CLI templates: resolution order, validation, revisions, detection, UI actions, dispatch PASS')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1 })
