;(function () {
  'use strict'
  if (location.origin !== 'https://wx.qq.com' || document.getElementById('wechat-bro-management')) return
  // The per-page secret lives only in this private closure, never on window
  // or in the DOM. Other scripts on wx.qq.com cannot issue raw admin requests
  // simply by calling the exposed CDP binding.
  const nonce = '__WB_UI_NONCE__'
  const host = document.createElement('div')
  host.id = 'wechat-bro-management'
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;pointer-events:none'
  const root = host.attachShadow({mode:'open'})
  root.innerHTML = [
    '<style>',
    ':host{font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#202124}',
    '*{box-sizing:border-box}button,input,textarea,select{font:inherit}',
    '#open{position:absolute;right:14px;top:12px;pointer-events:auto;background:#087f5b;color:white;border:0;border-radius:18px;padding:9px 16px;cursor:pointer;box-shadow:0 2px 7px #0003}',
    '#panel{pointer-events:auto;position:absolute;right:12px;top:53px;width:min(385px,calc(100vw - 24px));max-height:calc(100vh - 65px);overflow-y:auto;background:#fff;border-radius:12px;box-shadow:0 7px 29px #0004;border:1px solid #ddd}',
    '[hidden]{display:none!important}header{padding:12px 15px;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #eee}',
    'header strong{font-size:15px}#close{border:0;background:transparent;cursor:pointer;font-size:22px}',
    'nav{display:flex;padding:5px;gap:4px;border-bottom:1px solid #eee}',
    'nav button{flex:1;border:0;background:transparent;padding:9px 2px;border-radius:6px;cursor:pointer}',
    'nav button.active{background:#e3f2eb;color:#087f5b;font-weight:bold}',
    'section[data-pane]{padding:13px}label{font-weight:600;font-size:12px;display:block;margin:7px 0 5px}',
    'input,select,textarea{width:100%;border:1px solid #ddd;border-radius:6px;padding:8px;color:#222;background:white}',
    'select[data-wb-native]{display:none!important}',
    '.wb-trigger{width:100%;min-height:38px;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;text-align:left;border:1px solid #ddd;border-radius:6px;background:#fff;color:#222;font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer}',
    '.wb-trigger:focus-visible{outline:2px solid #087f5b;outline-offset:2px}',
    '.wb-trigger .wb-value{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.wb-trigger .wb-chevron{font-size:12px;flex-shrink:0;color:#555}',
    '#wb-menu{position:absolute;z-index:100;pointer-events:auto;overflow-y:auto;overscroll-behavior:contain;background:white;color:#222;border:1px solid #cfd6d2;border-radius:8px;box-shadow:0 8px 22px #0003;padding:4px;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}',
    '#wb-menu button{display:block;width:100%;text-align:left;font:inherit!important;line-height:1.45!important;font-size:13px!important;min-height:32px;padding:7px 9px;margin:0;background:transparent;border:0;border-radius:5px;color:inherit;cursor:pointer;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}',
    '#wb-menu button:hover,#wb-menu button.wb-active{background:#e7f4ee}',
    '#wb-menu button[aria-selected="true"]{font-weight:600;color:#087f5b}',

    'textarea{height:210px;resize:vertical;font:12px ui-monospace,monospace;white-space:pre}',
    'textarea.cli{height:96px;white-space:pre-wrap;word-break:break-all}',
    '.note code{font:11px ui-monospace,monospace;background:#f1f3f2;padding:0 3px;border-radius:3px}',
    '.actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}',
    '.actions button{padding:8px 10px;border-radius:6px;border:1px solid #ddd;background:#f6f6f6;cursor:pointer}',
    '.actions .primary{background:#087f5b;color:white;border-color:#087f5b}',
    '.note{font-size:11px;color:#666;line-height:1.5;margin:8px 0}',
    '#feedback{margin:6px 13px 12px;padding:9px;border-radius:6px;background:#f2f5f2;white-space:pre-wrap;word-break:break-word}',
    '#feedback.error{color:#aa2424;background:#fff0ec}',
    '</style>',
    '<button id="open" type="button" title="AI 助手设置">AI 助手</button>',
    '<div id="panel" hidden><header><strong>AI 助手设置</strong><button id="close" type="button" title="关闭" aria-label="关闭">×</button></header>',
    '<nav><button data-tab="chats" class="active">聊天</button>',
    '<button data-tab="agents">智能体</button><button data-tab="cli">命令行</button><button data-tab="docs">规则与记忆</button></nav>',
    '<section data-pane="chats"><div id="summary" class="note">加载中…</div>',
    '<label>联系人 / 群</label><select id="contacts"></select>',
    '<input id="context" maxlength="160" placeholder="或输入准确的联系人 / 群名">',
    '<div class="actions"><button id="current">使用当前聊天</button><button id="refresh">刷新</button></div>',
    '<label>智能体</label><select id="route"></select>',
    '<label>模式</label><select id="mode">',
    '<option value="maintainer">自动维护</option>',
    '<option value="assistant">助手 · 明确呼叫才回复</option></select>',
    '<div class="actions"><button id="watch" class="primary">关注 / 更新</button>',
    '<button id="unwatch">取消关注</button><button id="pause">暂停</button><button id="resume">恢复</button></div>',
    '<p class="note">关注配置长期有效；暂停仅持续到本次服务重启。文件传输助手由总管固定管理。回复用哪个命令行，请在「命令行」页设置。</p>',
    '</section>',
    '<section data-pane="agents" hidden><label>智能体</label><select id="agent"></select>',
    '<div id="agent-source" class="note"></div>',
    '<textarea id="agent-text" spellcheck="false" aria-label="智能体文件"></textarea>',
    '<div class="actions"><button id="agent-load">读取</button>',
    '<button id="agent-save" class="primary">保存智能体</button></div>',
    '<p class="note">可编辑说明和提示词；路由请在「聊天」页调整，命令行请在「命令行」页设置，其他配置保持不变。</p></section>',
    '<section data-pane="cli" hidden><label>范围</label>',
    '<select id="cli-scope"><option value="default">全局默认</option><option value="contact">当前选中的联系人 / 群</option></select>',
    '<div id="cli-target" class="note"></div>',
    '<label>命令行</label><select id="cli-preset"></select>',
    '<label>命令模板</label>',
    '<textarea id="cli-text" class="cli" spellcheck="false" aria-label="命令模板"></textarea>',
    '<div id="cli-effective" class="note"></div>',
    '<div class="actions"><button id="cli-load">读取</button>',
    '<button id="cli-save" class="primary">保存命令行</button><button id="cli-clear">恢复默认</button></div>',
    '<div id="cli-help" class="note"></div></section>',
    '<section data-pane="docs" hidden><label>范围</label>',
    '<select id="scope"><option value="global">全局</option><option value="contact">联系人 / 群</option></select>',
    '<input id="doc-contact" maxlength="160" placeholder="联系人 / 群名" hidden>',
    '<label>文档</label><select id="kind"><option value="rules">规则</option>',
    '<option value="memory">记忆</option></select>',
    '<textarea id="doc-text" spellcheck="false" aria-label="规则与记忆"></textarea>',
    '<div class="actions"><button id="doc-load">读取</button>',
    '<button id="doc-save" class="primary">保存文档</button></div>',
    '<p class="note">文件保存在本机的数据目录，不会向微信联系人发送消息。</p></section>',
    '<div id="feedback" role="status" hidden></div></div>'
  ].join('')
  document.body.appendChild(host)
  const el = id => root.getElementById(id)
  const pending = new Map()
  let seq = 0, catalog = null, agentRev = null, docRev = null, cliState = null
  const STATE_ZH = { watching: '关注中', paused: '已暂停', resident: '常驻', unwatched: '未关注' }
  const TYPE_ZH = { contact: '单聊', room: '群聊', orchestrator: '总管' }
  const SOURCE_ZH = { contact: '该聊天单独设置', default: '全局默认', agent: '服务启动参数或智能体配置', builtin: '内置默认' }
  const CUSTOM = '__custom'
  // Replace native macOS select popups: they do not reliably respect the
  // Shadow DOM's font size/viewport and can render huge and misplaced.
  // Keep the original select elements as the single source of form state.
  const menu = document.createElement('div')
  menu.id = 'wb-menu'
  menu.setAttribute('role', 'listbox')
  menu.hidden = true
  root.appendChild(menu)
  const triggers = new Map()
  let openSelectId = null
  let activeOption = -1

  function syncSelect(id) {
    const select = el(id), trigger = triggers.get(id)
    if (!trigger) return
    const selected = [...select.options].find(option => option.value === select.value)
    trigger.querySelector('.wb-value').textContent = selected ? selected.textContent : ''
    trigger.querySelector('.wb-value').style.color = !select.value ? '#666' : '#222'
  }

  function closeSelectMenu() {
    if (openSelectId) {
      triggers.get(openSelectId).setAttribute('aria-expanded', 'false')
    }
    openSelectId = null
    menu.hidden = true
    menu.replaceChildren()
  }

  function activate(index) {
    const items = [...menu.querySelectorAll('button[role="option"]')]
    if (!items.length) return
    activeOption = Math.min(items.length - 1, Math.max(0, index))
    for (let i = 0; i < items.length; i++) {
      items[i].classList.toggle('wb-active', i === activeOption)
    }
    items[activeOption].scrollIntoView({ block: 'nearest' })
  }

  function chooseOption(value) {
    if (!openSelectId) return
    const id = openSelectId
    const select = el(id)
    select.value = value
    syncSelect(id)
    closeSelectMenu()
    select.dispatchEvent(new Event('change', { bubbles: true }))
    // A programmatic change event is untrusted; this callback is only
    // reachable from a verified pointer/keyboard gesture in our menu.
    if (id === 'agent') {
      agentRev = null
      attempt(loadAgent)
    }
    triggers.get(id).focus()
  }

  function openSelectMenu(id) {
    if (openSelectId === id) { closeSelectMenu(); return }
    closeSelectMenu()
    const select = el(id), trigger = triggers.get(id)
    openSelectId = id
    trigger.setAttribute('aria-expanded', 'true')
    menu.setAttribute('aria-labelledby', trigger.id)
    menu.replaceChildren()
    const options = [...select.options].filter(option => !option.disabled)
    options.forEach((option, index) => {
      const item = document.createElement('button')
      item.type = 'button'
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(option.value === select.value))
      item.textContent = option.textContent
      item.title = option.textContent
      item.addEventListener('click', event => {
        if (event.isTrusted) chooseOption(option.value)
      })
      menu.appendChild(item)
    })
    if (!options.length) {
      closeSelectMenu()
      return
    }
    menu.hidden = false
    const rect = trigger.getBoundingClientRect()
    const menuHeight = Math.min(256, menu.scrollHeight)
    const below = window.innerHeight - rect.bottom - 8
    const above = rect.top - 8
    const showAbove = below < Math.min(menuHeight, 128) && above > below
    const available = Math.max(48, showAbove ? above : below)
    const height = Math.min(menuHeight, available)
    menu.style.maxHeight = height + 'px'
    menu.style.width = Math.min(rect.width, window.innerWidth - 16) + 'px'
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - rect.width - 8)) + 'px'
    menu.style.top = Math.max(4, showAbove ? rect.top - height - 4 : rect.bottom + 4) + 'px'
    activeOption = options.findIndex(option => option.value === select.value)
    activate(Math.max(0, activeOption))
  }

  for (const id of ['contacts', 'route', 'mode', 'agent', 'cli-scope', 'cli-preset', 'scope', 'kind']) {
    const native = el(id)
    native.dataset.wbNative = 'true'
    const trigger = document.createElement('button')
    trigger.id = id + '-button'
    trigger.className = 'wb-trigger'
    trigger.type = 'button'
    trigger.setAttribute('aria-haspopup', 'listbox')
    trigger.setAttribute('aria-controls', 'wb-menu')
    trigger.setAttribute('aria-expanded', 'false')
    const label = document.createElement('span')
    label.className = 'wb-value'
    const arrow = document.createElement('span')
    arrow.className = 'wb-chevron'
    arrow.textContent = '⌄'
    arrow.setAttribute('aria-hidden', 'true')
    trigger.append(label, arrow)
    native.insertAdjacentElement('afterend', trigger)
    triggers.set(id, trigger)
    syncSelect(id)
    trigger.addEventListener('click', event => {
      if (event.isTrusted) openSelectMenu(id)
    })
    trigger.addEventListener('keydown', event => {
      if (!event.isTrusted) return
      if (event.key === 'Escape') { closeSelectMenu(); return }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (openSelectId === id) {
          const option = [...native.options].filter(item => !item.disabled)[activeOption]
          if (option) chooseOption(option.value)
        } else openSelectMenu(id)
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (openSelectId !== id) openSelectMenu(id)
        else activate(activeOption + (event.key === 'ArrowDown' ? 1 : -1))
      } else if (event.key === 'Tab') closeSelectMenu()
    })
  }
  root.addEventListener('pointerdown', event => {
    if (openSelectId && !menu.contains(event.target) &&
        event.target !== triggers.get(openSelectId) &&
        !triggers.get(openSelectId).contains(event.target)) closeSelectMenu()
  }, true)
  el('panel').addEventListener('scroll', closeSelectMenu, { passive: true })
  window.addEventListener('resize', closeSelectMenu)
  function alert(message, isError = false) {
    const node = el('feedback')
    node.hidden = !message
    node.textContent = String(message || '')
    node.classList.toggle('error', isError)
  }
  function request(action, fields) {
    return new Promise((resolve,reject) => {
      const id = 'u' + (++seq)
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error('请求超时：请检查 wechat-bro 服务是否在运行'))
      }, 16000)
      pending.set(id,{
        ok: data => {clearTimeout(timer);resolve(data)},
        fail: reason => {clearTimeout(timer);reject(Error(reason))}
      })
      try {
        if (typeof window.wechatBroUiBridge !== 'function') throw Error('管理通道不可用，请刷新微信网页')
        window.wechatBroUiBridge(nonce,id, Object.assign({action},fields || {}))
      } catch (error) {
        const item = pending.get(id); pending.delete(id)
        item.fail(error.message)
      }
    })
  }
  window.__wechatBroUiResponse = (id, result) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    if (result && result.ok) entry.ok(result.data)
    else entry.fail(result && result.error || '管理操作失败')
  }
  function fill(id, entries, placeholder) {
    const node = el(id), old = node.value
    node.replaceChildren()
    if (placeholder) node.add(new Option(placeholder,''))
    for (const entry of entries) node.add(new Option(entry.label,entry.value))
    if ([...node.options].some(option => option.value === old)) node.value = old
    syncSelect(id)
    if (openSelectId === id) closeSelectMenu()
  }
  function selectedChat() { return el('context').value.trim() || el('contacts').value }
  async function attempt(fn, message) {
    alert('')
    try {
      await fn()
      if (message) alert(message)
    } catch(error) { alert(error.message,true) }
  }
  async function refresh() {
    catalog = await request('catalog')
    const orch = catalog.orchestrator
    const states = orch && orch.contexts || []
    el('summary').textContent = orch
      ? '总管已连接 · 关注 ' + states.filter(s => s.watching).length + ' 个聊天'
      : '总管未运行：' + (catalog.statusError || '请启动 wechat-bro 服务')
    fill('contacts', [
      ...catalog.contacts.map(name => ({value:name,label:name === 'filehelper' ? '文件传输助手' : name})),
      ...catalog.rooms.map(name => ({value:name,label:'[群] ' + name}))
    ],'选择联系人或群')
    fill('route',catalog.agents.filter(a=>a.type!=='orchestrator').map(a=>({
      value:a.name,label:a.name+'（'+(TYPE_ZH[a.type]||a.type)+'）'
    })),'自动选择')
    fill('agent',catalog.agents.map(a=>({value:a.name,label:a.name})))
    syncActiveChat(true)
  }
  function updateSelection() {
    const current = selectedChat()
    const s = catalog && catalog.orchestrator && catalog.orchestrator.contexts &&
      catalog.orchestrator.contexts.find(item => item.context === current)
    // A newly highlighted chat must not inherit the previous chat's
    // selected Agent or assistant mode before a watch has been configured.
    el('route').value = s && s.agent || ''
    el('mode').value = s && s.mode || 'maintainer'
    syncSelect('route')
    syncSelect('mode')
    if (s) alert('当前：'+(STATE_ZH[s.state]||s.state)+' · '+(s.agent||'未分配智能体') +
      (s.cli ? ' · 命令行 '+cliName(s.cli.name)+'（'+(SOURCE_ZH[s.cli.source]||s.cli.source)+'）' : ''))
    else alert('')
    if (cliState && el('cli-scope').value === 'contact') showCli()
  }
  function cleanRoutingName(value) {
    // Match WechatyBro.cleanName() exactly: contact routing and UI must use
    // the same canonical name, not an HTML nickname containing emoji <img>.
    return String(value || '')
      .replace(/<img[^>]*class="emoji emoji([0-9a-f]+)"[^>]*>/gi, (_, code) => {
        try { return String.fromCodePoint(parseInt(code, 16)) } catch { return '' }
      })
      .replace(/<[^>]+>/g, '').trim()
  }

  function currentChat() {
    // WeChat Web exposes getCurrentUserName(), not getCurrentChat().
    // Prefer the active contact model and its display name: the surrounding
    // header may also contain room member counts such as "(3)".
    const title = document.querySelector('.title_wrap .title_name')
    const active = document.querySelector('.chat_item.active[data-username]')
    const headerId = title && title.getAttribute('data-username')
    const listId = active && active.getAttribute('data-username')
    let modelId = null
    let contact = null
    try {
      const injector = window.angular && window.angular.element(document).injector()
      if (injector) {
        const chats = injector.get('chatFactory')
        const contacts = injector.get('contactFactory')
        modelId = chats.getCurrentUserName && chats.getCurrentUserName()
        const selectedId = modelId || headerId || listId
        if (selectedId) contact = contacts.getContact(selectedId)
      }
    } catch {}
    const id = modelId || headerId || listId
    if (!id) return null
    // If Angular is not ready or the chat is absent from its cache, read
    // only the name anchor (not .title_wrap with extra member counts).
    let name = ''
    try {
      // Prefer WechatyBro's canonical UserName -> name map. It already
      // normalizes emoji <img> elements to Unicode for command routing.
      const canonical = window.WechatyBro &&
        window.WechatyBro._userNameToName &&
        window.WechatyBro._userNameToName[id]
      if (typeof canonical === 'string' && canonical.trim()) name = canonical.trim()
      if (!name && contact) {
        const raw = (contact.getDisplayName && contact.getDisplayName()) ||
          contact.RemarkName || contact.NickName || ''
        name = cleanRoutingName(raw)
        if ((contact.isFileHelper && contact.isFileHelper()) ||
            id === 'filehelper' || name === '文件传输助手' ||
            name === 'File Transfer') name = 'filehelper'
      }
    } catch {}
    if (!name && headerId === id) name = cleanRoutingName(title.textContent)
    if (!name) return null
    const isRoom = !!(contact && contact.isRoomContact && contact.isRoomContact())
    return { id, name, isRoom }
  }

  let lastActiveSignature = null
  let syncQueued = false
  function syncActiveChat(force = false) {
    if (!catalog) return
    const selected = currentChat()
    if (!selected) return
    const signature = selected.id + '\n' + selected.name
    if (!force && signature === lastActiveSignature) return
    lastActiveSignature = signature

    const dropdown = el('contacts')
    // Remove only the prior temporary entry, not existing contacts.
    for (const option of [...dropdown.options]) {
      if (option.dataset.wbCurrentTemp === 'true') option.remove()
    }
    if (![...dropdown.options].some(option => option.value === selected.name)) {
      // Some active conversations have not been loaded into the contacts
      // catalogue yet. They must still be selectable without a manual entry.
      const option = new Option(
        (selected.isRoom ? '[群] ' : '') + selected.name, selected.name)
      option.dataset.wbCurrentTemp = 'true'
      dropdown.add(option)
    }
    dropdown.value = selected.name
    el('context').value = ''
    syncSelect('contacts')
    if (openSelectId === 'contacts') closeSelectMenu()
    updateSelection()
  }

  function scheduleActiveSync() {
    if (syncQueued) return
    syncQueued = true
    Promise.resolve().then(() => {
      syncQueued = false
      syncActiveChat()
    })
  }

  // WeChat changes the active chat in Angular and updates the title anchor.
  // Listen to both (rather than polling the whole page) so selection updates
  // even if the AI panel stays open while switching conversations.
  try {
    const injector = window.angular && window.angular.element(document).injector()
    const rootScope = injector && injector.get('$rootScope')
    const chats = injector && injector.get('chatFactory')
    if (rootScope && chats && typeof chats.getCurrentUserName === 'function') {
      rootScope.$watch(() => chats.getCurrentUserName(), scheduleActiveSync)
    }
  } catch {}
  const chatTitle = document.querySelector('.title_wrap')
  if (chatTitle) {
    new MutationObserver(scheduleActiveSync).observe(chatTitle, {
      subtree: true, characterData: true, childList: true,
      attributes: true, attributeFilter: ['data-username'],
    })
  }
  scheduleActiveSync()
  // A same-origin WeChat script must not be able to synthesize admin clicks.
  // CDP Input and real mouse/keyboard clicks set isTrusted; element.click()
  // and dispatchEvent() from page scripts do not.
  function bind(id,fn) {el(id).addEventListener('click', event => {
    if (!event.isTrusted) return
    fn()
  })}
  bind('open',()=>{
    el('panel').hidden = !el('panel').hidden
    if (!el('panel').hidden) {
      syncActiveChat(true)
      attempt(refresh)
    }
  })
  bind('close',()=>{el('panel').hidden = true})
  bind('refresh',()=>attempt(refresh,'状态已刷新'))
  bind('current',()=>{
    if (!currentChat()) return alert('无法获取当前聊天，请从列表选择',true)
    syncActiveChat(true)
  })
  el('contacts').addEventListener('change',()=>{el('context').value='';updateSelection()})
  el('context').addEventListener('change',updateSelection)
  for (const btn of root.querySelectorAll('nav button')) {
    btn.addEventListener('click',()=>{
      closeSelectMenu()
      for(const other of root.querySelectorAll('nav button')) other.classList.toggle('active',other===btn)
      for(const panel of root.querySelectorAll('[data-pane]')) panel.hidden=panel.dataset.pane!==btn.dataset.tab
      alert('')
      if (btn.dataset.tab === 'cli') attempt(loadCli)
    })
  }
  async function control(command,state) {
    const context = selectedChat()
    if (!context) return alert('请先选择聊天',true)
    await attempt(async()=>{
      const args = {command,context}
      if (command === 'watch') {
        args.mode = el('mode').value
        if (el('route').value) args.agent = el('route').value
      }
      if(state) args.state=state
      await request('control',args)
      await refresh()
    }, '已保存：'+context)
  }
  bind('watch',()=>control('watch'))
  bind('unwatch',()=>control('unwatch'))
  bind('pause',()=>control('pause','on'))
  bind('resume',()=>control('pause','off'))
  async function loadAgent() {
    const name=el('agent').value
    if(!name) throw Error('请选择智能体')
    const result=await request('agent-read',{name})
    agentRev=result.revision
    el('agent-text').value=result.content
    el('agent-source').textContent=result.source === 'bundled default'
      ? '内置智能体 · 保存后会创建你自己的覆盖文件' : '你自己的智能体文件'
  }
  el('agent').addEventListener('change',event=>{
    agentRev=null
    if(event.isTrusted) attempt(loadAgent)
  })
  bind('agent-load',()=>attempt(loadAgent,'已重新读取'))
  bind('agent-save',()=>attempt(async()=>{
    if (!agentRev) throw Error('请先读取智能体')
    const result=await request('agent-save',{
      name:el('agent').value,revision:agentRev,content:el('agent-text').value
    })
    agentRev=result.revision
    el('agent-source').textContent='你自己的智能体文件'
  },'智能体已保存'))
  // ── 命令行模板 ──────────────────────────────────────────────
  function cliName(name) { return name === 'custom' ? '自定义' : name }
  function cliTarget() { return el('cli-scope').value === 'contact' ? selectedChat() : null }
  function cliSaved() {
    if (!cliState) return null
    const target = cliTarget()
    if (el('cli-scope').value === 'default') return cliState.default || null
    return target && cliState.contacts[target] || null
  }
  function presetOptions() {
    const list = [{ value: '', label: el('cli-scope').value === 'default'
      ? '不设置 · 沿用服务启动参数（当前行为）' : '不设置 · 跟随全局默认' }]
    for (const item of cliState.detected) {
      const status = item.builtin
        ? (item.installed ? (item.name === 'pi' ? '可用（通过 npx）' : '已安装') : '未安装')
        : '已安装 · 需按其无头模式调整模板'
      list.push({ value: item.name, label: item.name + ' · ' + status })
    }
    list.push({ value: CUSTOM, label: '自定义模板' })
    return list
  }
  function showCli() {
    if (!cliState) return
    const scope = el('cli-scope').value
    const target = cliTarget()
    el('cli-target').textContent = scope === 'default'
      ? '全局默认会用于所有没有单独设置的聊天，包括文件传输助手。'
      : (target ? '对象：' + target : '请先在「聊天」页选择联系人或群')
    fill('cli-preset', presetOptions())
    const saved = cliSaved()
    const builtin = saved && Object.prototype.hasOwnProperty.call(cliState.builtins, saved)
    el('cli-preset').value = !saved ? '' : (builtin ? saved : CUSTOM)
    syncSelect('cli-preset')
    el('cli-text').value = !saved ? '' : (builtin ? cliState.builtins[saved] : saved)
    el('cli-text').placeholder = '例如：my-agent --prompt-file {task-path}'
    const fallback = cliState.default
      ? cliName(Object.prototype.hasOwnProperty.call(cliState.builtins, cliState.default) ? cliState.default : 'custom') + '（全局默认）'
      : '服务启动参数或智能体配置'
    const watched = target && catalog && catalog.orchestrator && (catalog.orchestrator.contexts || []).find(item => item.context === target)
    let effective
    if (scope === 'default') effective = saved ? '所有未单独设置的聊天都会用它。' : '未设置：各聊天沿用服务启动参数或智能体配置。'
    else if (saved) effective = '这个聊天会用它，不受全局默认影响。'
    else effective = '未单独设置：这个聊天会用 ' + fallback + (watched && watched.cli && !cliState.default
      ? '，目前是 ' + cliName(watched.cli.name) : '') + '。'
    el('cli-effective').textContent = effective + ' 保存后，下一条消息开始生效。'
  }
  function renderCliHelp() {
    const node = el('cli-help')
    node.replaceChildren()
    const intro = document.createElement('div')
    intro.textContent = '模板是一行终端命令，以下占位符会被替换成安全转义后的值；自定义模板必须包含 {task} 或 {task-path}：'
    node.appendChild(intro)
    for (const item of cliState.placeholders) {
      const line = document.createElement('div')
      const code = document.createElement('code')
      code.textContent = item.key
      line.append(code, ' ' + item.zh)
      node.appendChild(line)
    }
  }
  async function loadCli() {
    cliState = await request('cli-read')
    renderCliHelp()
    showCli()
  }
  el('cli-scope').addEventListener('change', showCli)
  el('cli-preset').addEventListener('change', () => {
    const value = el('cli-preset').value
    if (!cliState) return
    if (!value) el('cli-text').value = ''
    else if (value === CUSTOM) { if (!el('cli-text').value) el('cli-text').value = '' }
    else {
      const item = cliState.detected.find(entry => entry.name === value)
      el('cli-text').value = item ? item.template : ''
    }
  })
  el('cli-text').addEventListener('input', () => {
    // Editing a built-in line turns it into the owner's own template.
    // Typing into an empty choice makes it a custom template too.
    const value = el('cli-preset').value
    if (!cliState || value === CUSTOM) return
    const text = el('cli-text').value
    const changed = value ? cliState.builtins[value] !== text : text.trim() !== ''
    if (changed) {
      el('cli-preset').value = CUSTOM
      syncSelect('cli-preset')
    }
  })
  async function saveCli(clear) {
    if (!cliState) throw Error('请先读取命令行设置')
    const scope = el('cli-scope').value
    const context = cliTarget()
    if (scope === 'contact' && !context) throw Error('请先在「聊天」页选择联系人或群')
    let template = null
    if (!clear) {
      const preset = el('cli-preset').value
      const text = el('cli-text').value.replace(/\s*\n\s*/g, ' ').trim()
      if (preset && preset !== CUSTOM && cliState.builtins[preset] === el('cli-text').value) template = preset
      else if (preset === '') template = null
      else if (!text) throw Error('请填写命令模板')
      else template = text
    }
    const result = await request('cli-save', { scope, context, template, revision: cliState.revision })
    cliState.revision = result.revision
    cliState.default = result.default
    cliState.contacts = result.contacts
    showCli()
    if (catalog) refresh().catch(() => {})
  }
  bind('cli-load',()=>attempt(loadCli,'已读取命令行设置'))
  bind('cli-save',()=>attempt(()=>saveCli(false),'命令行已保存'))
  bind('cli-clear',()=>attempt(()=>saveCli(true),'已恢复默认'))

  function docParams() {
    return {scope:el('scope').value,kind:el('kind').value,context:el('doc-contact').value.trim()}
  }
  function invalidateDoc() {docRev=null;el('doc-text').value=''}
  el('scope').addEventListener('change',()=>{
    el('doc-contact').hidden=el('scope').value!=='contact'
    invalidateDoc()
  })
  el('kind').addEventListener('change',invalidateDoc)
  el('doc-contact').addEventListener('change',invalidateDoc)
  bind('doc-load',()=>attempt(async()=>{
    const result=await request('document-read',docParams())
    docRev=result.revision
    el('doc-text').value=result.content
  },'已读取文档'))
  bind('doc-save',()=>attempt(async()=>{
    if (!docRev) throw Error('请先读取文档')
    const result=await request('document-save',{
      ...docParams(),revision:docRev,content:el('doc-text').value
    })
    docRev=result.revision
  },'文档已保存'))
})()
