'use strict'
// A Chrome restart leaves WebHelm holding a tab id that no longer exists.
// Cleanup must release that Session instead of failing every startup.
const assert = require('assert')
const http = require('http')
const { destroyWechatWorkspace, chromeHasTarget } = require('../src/cdp')

function runtime() {
  let sessions = [{ session_id: 's1', workspace: 'WeChat', target_id: 'DEAD' }]
  const ops = []
  const request = async ({ op }) => {
    ops.push(op)
    if (op === 'list') return { sessions }
    if (op === 'workspace-delete') return { deleted: true }
    if (op === 'stop') { sessions = []; return { ok: true } }
    throw new Error('unexpected op ' + op)
  }
  return { ops, request }
}

async function main() {
  const gone = runtime()
  await destroyWechatWorkspace({ sessionId: 's1', request: gone.request, targetExists: async () => false })
  assert(gone.ops.includes('stop'), 'dead target: Session is released')

  const alive = runtime()
  await assert.rejects(
    destroyWechatWorkspace({ sessionId: 's1', request: alive.request, targetExists: async () => true }),
    /did not close/)
  assert(!alive.ops.includes('stop'), 'live target: Session is left alone')

  const chrome = http.createServer((req, res) => res.end(JSON.stringify([{ id: 'LIVE' }])))
  await new Promise(resolve => chrome.listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + chrome.address().port
  const request = async () => ({ ok: true, version: '3.0.44', managed_chrome: { endpoint }, chrome_guard: { status: 'healthy' } })
  delete process.env.WEBHELM_CDP_ENDPOINT
  delete process.env.WECHAT_BRO_PROFILE
  assert.strictEqual(await chromeHasTarget('LIVE', request), true)
  assert.strictEqual(await chromeHasTarget('DEAD', request), false)
  assert.strictEqual(await chromeHasTarget('DEAD', async () => { throw new Error('down') }), true, 'unknown stays alive')
  chrome.close()
  console.log('stale session tests passed')
}
main().catch(e => { console.error(e); process.exit(1) })
