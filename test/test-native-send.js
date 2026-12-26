'use strict'

// Regression: a message the owner types in the WeChat Web UI fires
// message:add:success from appendMessage() before sendMessage() serializes it.
// The hook must not mutate WeChat's live object, or webwxsendmsg goes out
// without FromUserName/ToUserName and WeChat rejects it (Ret 1).

const assert = require('assert')
const fs = require('fs')
const vm = require('vm')
const bridgeSource = fs.readFileSync(require.resolve('../src/wechat-bro.js'), 'utf8')
const contacts = {
  '@self': { UserName: '@self', NickName: 'Me' },
  filehelper: { UserName: 'filehelper', NickName: 'filehelper' },
  '@@room': { UserName: '@@room', NickName: 'Team', MemberList: [{ UserName: '@a1ce', NickName: 'Alice' }] },
  '@a1ce': { UserName: '@a1ce', NickName: 'Alice' },
}
const services = {
  accountFactory: { getUserName: () => '@self' },
  contactFactory: { getContact: name => contacts[name] || null },
}
const context = {
  window: {}, console: { log() {}, error: console.error, warn() {} }, document: { cookie: '' },
  angular: { element: () => ({ injector: () => ({ get: name => services[name] }) }) },
  MutationObserver: function () {}, setInterval, clearInterval, setTimeout, clearTimeout, Date,
}
context.window.window = context.window
vm.runInNewContext(bridgeSource, context)
const bridge = context.window.WechatyBro
context.WechatyBro = bridge
const emitted = []
bridge.emit = (event, data) => emitted.push({ event, data })
bridge._eventContactName = userName => (contacts[userName] ? contacts[userName].NickName : null)

assert.strictEqual(typeof bridge._onMessageAdded, 'function', 'message hook handler is exposed for tests')

// Owner types "hi" to filehelper in the native UI.
const live = {
  MsgType: 1, Content: 'hi', MsgId: 'local-1', LocalID: 'local-1', ClientMsgId: 'local-1',
  FromUserName: '@self', ToUserName: 'filehelper', CreateTime: 2000000000,
}
bridge._onMessageAdded(null, live)
assert.strictEqual(live.FromUserName, '@self', 'live message keeps FromUserName for webwxsendmsg')
assert.strictEqual(live.ToUserName, 'filehelper', 'live message keeps ToUserName for webwxsendmsg')
assert.strictEqual(live.from, undefined, 'live message is not annotated')
assert.strictEqual(emitted.length, 1, 'owner UI message is still emitted')
assert.strictEqual(emitted[0].event, 'message:text')
assert.strictEqual(emitted[0].data.from, 'Me')
assert.strictEqual(emitted[0].data.to, 'filehelper')
assert.strictEqual(emitted[0].data.FromUserName, undefined, 'emitted copy still hides internal UserNames')
assert.strictEqual(emitted[0].data.ToUserName, undefined, 'emitted copy still hides internal UserNames')

// Room message: sender prefix and mention rewrite apply to the copy only.
const roomContent = '@a1ce:\nhello @Alice\u2005'
const roomLive = {
  MsgType: 1, Content: roomContent, MsgId: 'room-1', FromUserName: '@@room', ToUserName: '@self', CreateTime: 2000000001,
}
bridge._onMessageAdded(null, roomLive)
assert.strictEqual(roomLive.Content, roomContent, 'live room message Content is untouched')
assert.strictEqual(roomLive.FromUserName, '@@room')
assert.strictEqual(emitted.length, 2)
assert.strictEqual(emitted[1].data.sender, 'Alice')
assert.ok(!/^@a1ce:/.test(emitted[1].data.Content), 'emitted copy has the sender prefix stripped')

console.log('ok - message hook emits a copy and leaves WeChat\'s outgoing message intact')
