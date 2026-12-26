'use strict'

// WeChat Web builds its full chat list once per QR login (SYNC_CONV ->
// chatFactory.initChatList). A page reload re-runs webwxinit, which returns
// only the most recent chats. The bridge remembers this login's chat ids in
// localStorage and hands the missing ones back to initChatList after reload.

const assert = require('assert')
const fs = require('fs')
const vm = require('vm')
const bridgeSource = fs.readFileSync(require.resolve('../src/wechat-bro.js'), 'utf8')

function makePage(storage, self) {
  const chatList = []
  const calls = { init: [], add: 0 }
  const chatFactory = {
    initChatList(list) { calls.init.push(list); for (const id of list.split(',')) if (id && !chatList.includes(id)) chatList.push(id) },
    addChatList(entries) {
      calls.add++
      for (const e of Array.isArray(entries) ? entries : [entries]) {
        const id = e.UserName || (e.FromUserName === self ? e.ToUserName : e.FromUserName)
        const at = chatList.indexOf(id)
        if (at !== -1) chatList.splice(at, 1)
        chatList.unshift(id)
      }
    },
  }
  const timers = []
  const context = {
    window: { localStorage: storage }, console: { log() {}, error() {}, warn() {} }, document: { cookie: '' },
    angular: { element: () => ({ injector: () => null }) },
    MutationObserver: function () {}, setInterval() { return 0 }, clearInterval() {},
    setTimeout(fn) { timers.push(fn); return timers.length }, clearTimeout() {}, Date,
  }
  context.window.window = context.window
  vm.runInNewContext(bridgeSource, context)
  const bridge = context.window.WechatyBro
  context.WechatyBro = bridge
  bridge.glue = { chatFactory, accountFactory: { getUserName: () => self } }
  return { bridge, chatFactory, chatList, calls, flush: () => { while (timers.length) timers.shift()() } }
}

function memoryStorage() {
  const data = {}
  return { getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v) }, data }
}

const storage = memoryStorage()

// 1. Fresh login: webwxinit adds the recent chats, the phone's SYNC_CONV adds the rest.
let page = makePage(storage, '@self')
assert.strictEqual(page.bridge._hookChatListMemory(), true)
page.chatFactory.addChatList([{ UserName: 'filehelper' }, { UserName: '@a' }])
page.chatFactory.initChatList('filehelper,@a,@@room1,@b,@c,@@room2')
page.chatFactory.addChatList({ FromUserName: '@d', ToUserName: '@self' })
page.flush()
let saved = JSON.parse(storage.data.wechatBroChatList)
assert.strictEqual(saved.self, '@self')
assert.deepStrictEqual(saved.ids, ['@d', '@a', 'filehelper', '@@room1', '@b', '@c', '@@room2'])
assert.deepStrictEqual(page.chatList, ['@d', '@a', 'filehelper', '@@room1', '@b', '@c', '@@room2'], 'original functions still run')

// Re-injection does not double-wrap.
page.bridge._hookChatListMemory()
page.chatFactory.addChatList({ UserName: '@e' })
assert.strictEqual(page.calls.add, 3, 'original addChatList runs once per call')

// 2. Reload in the same web session: webwxinit returns only a few recent chats.
page = makePage(storage, '@self')
page.bridge._hookChatListMemory()
page.chatFactory.addChatList([{ UserName: 'filehelper' }, { UserName: '@d' }])
assert.ok(page.bridge._restoreChatList() > 0)
assert.ok(['@a', '@@room1', '@b', '@c', '@@room2'].every(id => page.chatList.includes(id)), 'missing chats restored')
assert.strictEqual(page.chatList.indexOf('@d') < page.chatList.indexOf('@@room2'), true, 'recent chats stay on top')

// 3. New QR login (new self UserName): old ids are never used.
page = makePage(storage, '@other')
page.bridge._hookChatListMemory()
assert.strictEqual(page.bridge._restoreChatList(), 0, 'other login does not restore')
assert.deepStrictEqual(page.chatList, [])
page.chatFactory.addChatList({ UserName: '@x' })
page.flush()
assert.deepStrictEqual(JSON.parse(storage.data.wechatBroChatList), { self: '@other', at: JSON.parse(storage.data.wechatBroChatList).at, ids: ['@x'] })

// 4. Before login (no self) nothing is recorded or restored.
page = makePage(memoryStorage(), '')
page.bridge._hookChatListMemory()
page.chatFactory.addChatList({ UserName: '@y' })
page.flush()
assert.strictEqual(page.bridge._restoreChatList(), 0)

console.log('Chat list memory: record, no double wrap, restore after reload, per-login isolation PASS')
