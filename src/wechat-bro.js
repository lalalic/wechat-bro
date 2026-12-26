/**
 * WeChat Web Bridge — Event-Driven Edition
 *
 * Hooks into AngularJS internals to detect login/logout/QR events reactively
 * (no polling). Communicates with main process via window.sendToWebHelm().
 *
 * Event detection strategy:
 *   QR barcode:  $watch on loginScope.qrcodeUrl + MutationObserver fallback
 *   Login:       Object.defineProperty trap on MMCgi.isLogin + $rootScope events
 *   Logout:      Same property trap + monkey-patch loginFactory.loginout()
 */

;(function () {
  'use strict'

  if (window.WechatyBro && window.WechatyBro.vars && window.WechatyBro.vars.initState) {
    console.log('[WechatyBro] Already initialized, skipping')
    return
  }

  var retObj = { code: 0, message: '' }

  // === Cleanup registry — all watchers/observers register here ===
  var _cleanups = []
  function addCleanup(fn) { _cleanups.push(fn) }
  function runCleanups() {
    _cleanups.forEach(function (fn) { try { fn() } catch (e) {} })
    _cleanups.length = 0
  }

  function log() {
    console.log.apply(console, ['[WechatyBro]'].concat(Array.from(arguments)))
  }

  function angularIsReady() {
    return !!(
      typeof angular !== 'undefined' &&
      angular.element &&
      angular.element('body') &&
      angular.element(document).injector()
    )
  }

  function toLoginUrl(qrUrl) {
    if (!qrUrl || typeof qrUrl !== 'string') {
      return null
    }

    return qrUrl.replace('/qrcode/', '/l/')
  }

  function getSkey() {
    try {
      var injector = angular.element(document).injector()
      var accountFactory = injector.get('accountFactory')
      if (accountFactory.getSkey) return accountFactory.getSkey()
      if (window.MMCgi && window.MMCgi.skey) return window.MMCgi.skey
      return ''
    } catch (e) {
      return ''
    }
  }

  function getUserName() {
    try {
      var injector = angular.element(document).injector()
      var accountFactory = injector.get('accountFactory')
      return accountFactory.getUserName()
    } catch (e) {
      return null
    }
  }

  // Internal identity keys — never exposed externally. `name` is the sole identity.
  // WeChat UserName (@hash) is resolved internally at call time.
  var INTERNAL_KEYS = { UserName: 1, Uin: 1, PYQuanPin: 1, PYInitial: 1, RemarkPYQuanPin: 1, RemarkPYInitial: 1, EncryChatRoomId: 1 }

  // Localized display-name aliases for system accounts → canonical UserName.
  // FileHelper shows as "文件传输助手" in zh-CN; normalize so both names work
  // everywhere (send, get-contact, room-members, mentions). Add more here as
  // needed (e.g. "weixin" variants).
  var SYSTEM_ALIASES = {
    '文件传输助手': 'filehelper',
    'File Transfer': 'filehelper',
  }

  function asContact(contact, isForList=false){
    const empty=value=>value===0 || value===false || value==="" || (Array.isArray(value) && value.length===0)
    var selfUN = getUserName()
    var isSelf = selfUN && contact.UserName === selfUN
    // Canonical name: HTML/emoji stripped via cleanName. cleanName is idempotent,
    // so a value we return here can be echoed back by the agent and matched
    // exactly against the name map. 'me' is the constant identity for self.
    const base={
      name: isSelf ? 'me' : (contact.isFileHelper && contact.isFileHelper() ? 'filehelper' : cleanName(contact.getDisplayName && contact.getDisplayName())),
      isRoomContact: contact.isRoomContact?.(),
      isFileHelper: contact.isFileHelper?.(),
      isContact: contact.isContact?.(),
    }

    if(isForList){
      return base
    }

    const result = Object.keys(contact).reduce(function (acc, key) {
      if(typeof(contact[key])=="function"){ 
        try {
          if(key.startsWith("get")) {
            let value = contact[key]()
            if(!empty(value)){
              let propName = key.slice(3)
              acc[propName] = value
            }
          }else if(key.startsWith("is")) {
            if(!!contact[key]()){
              acc[key] = true
            }
          }else if(key.startsWith("has")) {
            acc[key]= !!contact[key]()
          }
        } catch (e) {
          // Skip methods that throw (e.g. isInChatroom during init).
          // A single throwing method should not crash the whole contact.
        }
        return acc
      }else if(INTERNAL_KEYS[key] || empty(contact[key])){
        // skip internal identity keys & empty values
      }else{
        acc[key] = contact[key]
      }
      return acc
    }, base)

    // MemberList is NOT returned on contact objects — use the dedicated
    // `room-members` command to fetch members of a room.
    delete result.MemberList

    if(!WechatyBro.requireThumb){
      delete result.HeadImgUrl
    }
    return result
  }

  /** Convert emoji <img> tags to Unicode chars, then strip remaining HTML */
  function cleanName(s) {
    return (s || '')
      .replace(/<img[^>]*class="emoji emoji([0-9a-f]+)"[^>]*>/gi, function (_, code) {
        try { return String.fromCodePoint(parseInt(code, 16)) } catch (e) { return '' }
      })
      .replace(/<[^>]+>/g, '').trim()
  }

  /** Convert a-z/A-Z/0-9 to Unicode mathematical bold */
  function _toBold(t) {
    return t.replace(/[A-Za-z0-9]/g, function (c) {
      var p = c.charCodeAt(0)
      if (p >= 0x41 && p <= 0x5A) return String.fromCodePoint(p - 0x41 + 0x1D5D4)
      if (p >= 0x61 && p <= 0x7A) return String.fromCodePoint(p - 0x61 + 0x1D5EE)
      return String.fromCodePoint(p - 0x30 + 0x1D7EC)
    })
  }
  function _toItalic(t) {
    return t.replace(/[A-Za-z]/g, function (c) {
      var p = c.charCodeAt(0)
      if (p >= 0x41 && p <= 0x5A) return String.fromCodePoint(p - 0x41 + 0x1D608)
      return String.fromCodePoint(p - 0x61 + 0x1D622)
    })
  }
  function _toBoldItalic(t) {
    return t.replace(/[A-Za-z]/g, function (c) {
      var p = c.charCodeAt(0)
      if (p >= 0x41 && p <= 0x5A) return String.fromCodePoint(p - 0x41 + 0x1D63C)
      return String.fromCodePoint(p - 0x61 + 0x1D656)
    })
  }
  function _toMono(t) {
    return t.replace(/[A-Za-z0-9]/g, function (c) {
      var p = c.charCodeAt(0)
      if (p >= 0x41 && p <= 0x5A) return String.fromCodePoint(p - 0x41 + 0x1D670)
      if (p >= 0x61 && p <= 0x7A) return String.fromCodePoint(p - 0x61 + 0x1D68A)
      return String.fromCodePoint(p - 0x30 + 0x1D7F6)
    })
  }

  /** Hidden AI watermark: zero-width chars invisible to humans but detectable programmatically */
  var AI_WATERMARK = '\u200B\u200C\u200B\u200C'

  /** Visible bot marker for messages to filehelper/self: those chats double as
   *  private notepads the bot writes to (logs, notes, status). A robot icon
   *  prefix lets a human tell bot-written entries from manually typed ones. */
  var BOT_ICON = '🤖'

  /** Convert markdown formatting to Unicode-styled plain text */
  function mdToUnicode(md) {
    var r = md
    r = r.replace(/```([^`]+)```/g, function (_, c) { return _toMono(c.trim()) })
    r = r.replace(/`([^`]+)`/g, function (_, c) { return _toMono(c) })
    r = r.replace(/\*\*\*(.+?)\*\*\*/g, function (_, t) { return _toBoldItalic(t) })
    r = r.replace(/\*\*(.+?)\*\*/g, function (_, t) { return _toBold(t) })
    r = r.replace(/\*(.+?)\*/g, function (_, t) { return _toItalic(t) })
    r = r.replace(/^### (.+)$/gm, function (_, t) { return '  ' + _toBold(t) })
    r = r.replace(/^## (.+)$/gm, function (_, t) { return _toBold(t) })
    r = r.replace(/^# (.+)$/gm, function (_, t) { return _toBold(t) + '\n\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501' })
    r = r.replace(/^[-*] (.+)$/gm, '  \u2022 $1')
    r = r.replace(/^(\d+)\. (.+)$/gm, function (_, n, t) {
      var num = parseInt(n, 10)
      // Use circled numbers ①-⑳ for 1-20, fall back to bold number
      var prefix = (num >= 1 && num <= 20) ? String.fromCharCode(0x2460 + num - 1) : _toBold(n + '.')
      return '  ' + prefix + ' ' + t
    })
    r = r.replace(/^---+$/gm, '\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501')
    r = r.replace(/^> (.+)$/gm, '\u2503 $1')
    r = r.replace(/~~(.+?)~~/g, function (_, t) {
      return t.split('').map(function (c) { return c + '\u0336' }).join('')
    })
    return r
  }

  function buildScanPayload(code, url, extra) {
    var payload = {
      code: code,
      url: url,
      loginUrl: toLoginUrl(url),
    }

    if (extra && typeof extra === 'object') {
      Object.keys(extra).forEach(function (key) {
        payload[key] = extra[key]
      })
    }

    return payload
  }

  // ==========================================================================
  // Core bridge object
  // ==========================================================================
  window.WechatyBro = {
    vars: {
      initState: false,
      heartBeatTimmer: null,
      scanCode: null,
      scanUrl: null,
      loginState: false,
      contactsReady: false,
      loginConfirmTimer: null,
      lastLoginConfirmClickAt: 0,
    },
    glue: {},

    // Contact name ↔ UserName maps. The agent-facing identity is the contact's
    // display `name` (what users call them); UserName (@hash) is WeChat's stable
    // internal key, resolved at call time. name maps to an ARRAY — more than one
    // entry means the name is ambiguous and actions must error out.
    _nameToUserNames: {},  // '李诚' → ['@hash...']   (>1 = ambiguous)
    _userNameToName: {},   // '@hash...' → '李诚'

    // Media echoes can have a different server MsgId than the local send.
    _sentMsgIds: {},
    _sentMessages: [],
    _pendingSentMessages: [],
    _SENT_MSG_TTL: 60 * 60 * 1000,  // 1 hour
    _SENT_MEDIA_TTL: 5 * 60 * 1000,
    _SENT_MSG_MAX: 1000,

    _trackSentMsg: function (msg) {
      var id = msg && (msg.MsgId || msg.ClientMsgId || msg.MsgSvrID)
      var now = Date.now()
      if (id) WechatyBro._sentMsgIds[id] = now
      if (msg && msg.MsgType !== 1) {
        WechatyBro._sentMessages.push({
          at: now, to: msg.ToUserName, type: msg.MsgType,
          mediaId: msg.MediaId || '', fileName: msg.FileName || '', fileSize: msg.FileSize || 0,
          ids: [msg.MsgId, msg.ClientMsgId, msg.MsgSvrID, msg.LocalID].filter(Boolean),
        })
      }
      // Purge if over limit
      var keys = Object.keys(WechatyBro._sentMsgIds)
      if (keys.length > WechatyBro._SENT_MSG_MAX) {
        var cutoff = now - WechatyBro._SENT_MSG_TTL
        keys.forEach(function (k) {
          if (WechatyBro._sentMsgIds[k] < cutoff) delete WechatyBro._sentMsgIds[k]
        })
      }
      var messageCutoff = now - WechatyBro._SENT_MEDIA_TTL
      WechatyBro._sentMessages = WechatyBro._sentMessages.filter(function (entry) { return entry.at >= messageCutoff })
      WechatyBro._pendingSentMessages = WechatyBro._pendingSentMessages.filter(function (entry) { return entry.at >= messageCutoff })
    },

    _trackPendingSentMsg: function (msg) {
      if (!msg) return
      WechatyBro._pendingSentMessages.push({
        at: Date.now(), to: msg.ToUserName, type: msg.MsgType,
        fileName: msg.FileName || '',
      })
    },

    _clearPendingSentMsg: function (msg) {
      if (!msg) return
      for (var i = WechatyBro._pendingSentMessages.length - 1; i >= 0; i--) {
        var entry = WechatyBro._pendingSentMessages[i]
        if (entry.to === msg.ToUserName && entry.type === msg.MsgType) {
          WechatyBro._pendingSentMessages.splice(i, 1)
          return
        }
      }
    },

    _isSentByUs: function (msgId) {
      if (!msgId) return false
      return !!WechatyBro._sentMsgIds[msgId]
    },

    _isSentByUsMessage: function (msg) {
      if (!msg || msg.MsgType === 1) return false
      var self = getUserName()
      if (!self || msg.FromUserName !== self) return false
      var now = Date.now()
      var match = -1
      var matchScore = 0
      for (var i = 0; i < WechatyBro._sentMessages.length; i++) {
        var entry = WechatyBro._sentMessages[i]
        if (now - entry.at > WechatyBro._SENT_MEDIA_TTL || entry.to !== msg.ToUserName || entry.type !== msg.MsgType) continue
        var score = 0
        if (entry.ids.indexOf(msg.MsgId) !== -1 || entry.ids.indexOf(msg.ClientMsgId) !== -1 || entry.ids.indexOf(msg.MsgSvrID) !== -1 || entry.ids.indexOf(msg.LocalID) !== -1) score = 4
        else if (entry.mediaId && msg.MediaId && entry.mediaId === msg.MediaId) score = 3
        else if (entry.fileName && msg.FileName && entry.fileName === msg.FileName &&
          (!entry.fileSize || !msg.FileSize || entry.fileSize === msg.FileSize)) score = 2
        if (score > matchScore) { match = i; matchScore = score }
      }
      if (match >= 0 && matchScore) {
        WechatyBro._sentMessages.splice(match, 1)
        return true
      }
      for (var pi = 0; pi < WechatyBro._pendingSentMessages.length; pi++) {
        var pending = WechatyBro._pendingSentMessages[pi]
        if (now - pending.at <= WechatyBro._SENT_MEDIA_TTL && pending.to === msg.ToUserName && pending.type === msg.MsgType &&
          (!pending.fileName || !msg.FileName || pending.fileName === msg.FileName)) {
          WechatyBro._pendingSentMessages.splice(pi, 1)
          return true
        }
      }
      return false
    },

    _shouldEmitMessage: function (msg) {
      if (!msg || msg.MsgType === 10000 || msg.MsgType === 10002) return false
      if (msg.MsgType !== 1 && WechatyBro._isSentByUsMessage(msg)) return false
      if (msg.MsgType === 49) return false
      return true
    },

    // Dedup: track seen MsgIds to suppress replayed messages (e.g. after relogin)
    _seenMsgIds: {},
    _SEEN_MSG_MAX: 2000,
    _SEEN_MSG_TTL: 2 * 60 * 60 * 1000,  // 2 hours

    // Cross-login replay suppression: highest CreateTime seen so far.
    // Survives process restarts via wx_last_msg_time HTTP cookie.
    _lastMsgTime: 0,
    // Snapshot of the previous session's last-seen time, taken at init.
    // emitTypedMessage compares against THIS (static) value — never against
    // _lastMsgTime, which updates on every message and would drop live
    // messages sharing a CreateTime second with an earlier one (chat bursts).
    _replayCutoff: 0,

    /** Read wx_last_msg_time from document.cookie, set the replay-cutoff
     *  snapshot and seed _lastMsgTime. Called on init and after page reload
     *  (cookie is set by the bridge). */
    _loadLastMsgTime: function () {
      try {
        var m = document.cookie.match(/\bwx_last_msg_time=(\d+)/)
        if (m) {
          WechatyBro._lastMsgTime = parseInt(m[1], 10) || 0
          WechatyBro._replayCutoff = WechatyBro._lastMsgTime
          log('Loaded lastMsgTime=' + WechatyBro._lastMsgTime + ' from cookie')
        }
      } catch (e) { /* ignore */ }
    },

    /** Persist _lastMsgTime back to document.cookie so the bridge picks it up
     *  on saveCookies() and it survives process restarts. Debounced to avoid
     *  hammering document.cookie on every message. */
    _saveLastMsgTime: function () {
      if (WechatyBro._saveLastMsgTimer) clearTimeout(WechatyBro._saveLastMsgTimer)
      WechatyBro._saveLastMsgTimer = setTimeout(function () {
        WechatyBro._saveLastMsgTimer = null
        var t = WechatyBro._lastMsgTime
        if (t <= 0) return
        try {
          document.cookie = 'wx_last_msg_time=' + t +
            '; path=/; max-age=86400; SameSite=Lax'
        } catch (e) { /* ignore */ }
      }, 2000)  // debounce 2s
    },

    /** Build name ↔ UserName maps from current contacts. Called on contacts-ready.
     *  `name` is the display name (cleanName(getDisplayName) — what users call the
     *  contact, with HTML/emoji normalized so it round-trips exactly); `UserName`
     *  (@hash) is WeChat's stable unique internal key. A name shared by multiple
     *  contacts is recorded as ambiguous (array length > 1) — actions referencing
     *  it must error so the user can disambiguate (e.g. set a unique remark name). */
    _buildNameMaps: function () {
      WechatyBro._nameToUserNames = {}
      WechatyBro._userNameToName = {}
      try {
        var contactFactory = WechatyBro.glue.contactFactory
        if (!contactFactory) return
        var all = contactFactory.getAllContacts()
        var collisions = 0

        Object.values(all).forEach(function (c) {
          if (!c.UserName) return
          var name = cleanName((c.getDisplayName && c.getDisplayName()) || '') || c.UserName
          // Normalize system accounts to canonical names regardless of locale
          if ((c.isFileHelper && c.isFileHelper()) || SYSTEM_ALIASES[name]) {
            name = SYSTEM_ALIASES[name] || name
          }
          WechatyBro._userNameToName[c.UserName] = name
          var arr = WechatyBro._nameToUserNames[name]
          if (!arr) {
            WechatyBro._nameToUserNames[name] = [c.UserName]
          } else {
            arr.push(c.UserName)
            collisions++
            log('ambiguous name: "' + name + '" now has ' + arr.length + ' contacts')
          }
        })

        log('Name maps built:', Object.keys(WechatyBro._userNameToName).length, 'contacts',
            collisions ? ('(' + collisions + ' duplicate names)') : '')
      } catch (e) {
        log('_buildNameMaps error:', e.message)
      }
    },

    /** Lenient resolve: identifier → UserName (first match) or null.
     *  Used internally for best-effort lookups (mention parsing, simulate).
     *  Accepts a display name, '@hash' UserName, 'me', or a system account. */
    _resolveUserName: function (id) {
      if (!id) return null
      // Normalize localized system-account display names → canonical UserName
      if (SYSTEM_ALIASES[id]) id = SYSTEM_ALIASES[id]
      // Direct UserName (starts with @) or system account — unambiguous, pass through
      if (id.charAt(0) === '@' || id === 'filehelper' || id === 'weixin') return id
      // 'me' always refers to the account owner
      if (id === 'me') return getUserName()
      var arr = WechatyBro._nameToUserNames[id] || WechatyBro._nameToUserNames[id.toLowerCase()]
      return (arr && arr[0]) || null
    },

    /** Strict resolve for ACTIONS (send, upload, room-members, …). Throws on
     *  ambiguous name (>1 match) or unknown name. '@hash' UserName, 'me', and
     *  system accounts pass through unchanged (used internally during login).
     *  The thrown Error message is surfaced to the calling agent so it can ask
     *  the user to disambiguate. */
    _requireUserName: function (name) {
      if (!name) throw new Error('contact name is required')
      // Normalize localized system-account display names → canonical UserName
      if (SYSTEM_ALIASES[name]) name = SYSTEM_ALIASES[name]
      if (name.charAt(0) === '@' || name === 'filehelper' || name === 'weixin') return name
      if (name === 'me') {
        var self = getUserName()
        if (!self) throw new Error('not logged in')
        return self
      }
      var arr = WechatyBro._nameToUserNames[name] || WechatyBro._nameToUserNames[name.toLowerCase()]
      if (!arr || arr.length === 0) {
        throw new Error('no contact found named "' + name + '"')
      }
      if (arr.length > 1) {
        throw new Error('name "' + name + '" matches ' + arr.length + ' contacts; please disambiguate (e.g. set a unique remark name with setRemark)')
      }
      return arr[0]
    },

    /** Get the agent-facing name for a UserName. 'me' for self, otherwise the
     *  cleaned display name (or null if unknown). Used in events/mentions. */
    _resolveName: function (userName) {
      if (!userName) return userName
      var selfUserName = getUserName()
      if (selfUserName && userName === selfUserName) return 'me'
      return WechatyBro._userNameToName[userName] || null
    },

    /** Get the agent-facing contact NAME for a UserName in message events.
     *  'me' for self, otherwise the cleaned display name. Falls back to a live
     *  contact lookup when the name map is stale/missing (e.g. late-loaded
     *  rooms), so events never leak internal @hash UserNames. null if unknown. */
    _eventContactName: function (userName) {
      if (!userName) return null
      var name = WechatyBro._resolveName(userName)
      if (name) return name
      try {
        var c = WechatyBro.getContact(userName)
        if (c && c.name) return c.name
      } catch (e) { /* ignore */ }
      return null
    },

    /** Get the agent-facing name for a room member entry.
     *  Priority: friend's contact name (RemarkName/NickName via getDisplayName)
     *  > member's global NickName > member's room DisplayName (alias).
     *  This makes contact name the universal identity — room aliases are only
     *  used as a last-resort fallback for strangers with no NickName. */
    _memberContactName: function (m, contactFactory) {
      if (!m) return ''
      // Self
      var selfUserName = getUserName()
      if (selfUserName && m.UserName === selfUserName) return 'me'
      // Friend? Use their global contact name.
      if (contactFactory) {
        try {
          var full = contactFactory.getContact(m.UserName)
          if (full) {
            var n = cleanName(full.getDisplayName && full.getDisplayName())
            if (n) return n
          }
        } catch (e) {}
      }
      // Stranger — use global NickName if present, else room alias.
      return cleanName(m.NickName) || cleanName(m.DisplayName) || ''
    },

    emit: function (event, data) {
      log('emit:', event, typeof data === 'object' ? JSON.stringify(data).substring(0, 120) : data)
      // Prefer the WebHelm binding; retain the old callback for embedded
      // Puppeteer/Playwright/Electron/iOS hosts that inject this bridge.
      // This compatibility path does NOT launch or depend on Puppeteer.
      var receiver = typeof window.sendToWebHelm === 'function'
        ? window.sendToWebHelm
        : window.sendToPuppeteer
      if (typeof receiver === 'function') receiver(event, data)
    },

    angularIsReady: angularIsReady,

    getAccount: function () {
      return this.getContact(getUserName())
    },

    getContact: function (id) {
      // Strict resolve (throws on ambiguous/unknown name). @hash/'me'/system ids
      // pass straight through — internal callers (login retry, message events) use
      // those and must not throw.
      var userName
      try {
        userName = WechatyBro._requireUserName(id)
      } catch (e) {
        userName = null
      }

      try {
        var injector = angular.element(document).injector()
        var contactFactory = injector.get('contactFactory')

        // Fast path: we have a UserName from the map
        if (userName) {
          var contact = contactFactory.getContact(userName)
          if (contact) return asContact(contact)
        }

        // If id looks like an @hash, try direct lookup
        if (typeof id === 'string' && id.charAt(0) === '@') {
          var direct = contactFactory.getContact(id)
          if (direct) return asContact(direct)
        }

        // Fallback: scan all contacts by display name (covers contacts
        // loaded after the last contacts-ready rebuild, e.g. late rooms).
        var all = contactFactory.getAllContacts()
        var contacts = Object.values(all)
        var idClean = cleanName(id).toLowerCase()

        var matches = contacts.filter(function (c) {
          if (!c.UserName) return false
          var cName = cleanName((c.getDisplayName && c.getDisplayName()) || '')
          return cName.toLowerCase() === idClean
        })

        if (matches.length === 1) {
          return asContact(matches[0])
        }
        if (matches.length > 1) {
          throw new Error('name "' + id + '" matches ' + matches.length + ' contacts; please disambiguate (e.g. set a unique remark name with setRemark)')
        }

        log('getContact: no contact found for "' + id + '"')
        return { name: null }
      } catch (e) {
        log('getContact error:', e.message)
        return { name: null }
      }
    },

    contactList: function (filter=a=>true) {
      try {
        var injector = angular.element(document).injector()
        var contactFactory = injector.get('contactFactory')
        var accountFactory = injector.get('accountFactory')
        var selfUserName = accountFactory.getUserName() || ''
        var all = contactFactory.getAllContacts()
        return Object.values(all).filter(filter).map(a=>asContact(a, true))
      } catch (e) {
        log('contactList error:', e.message)
        return []
      }
    },

     /**
     * Get members of a group chat (room).
     * Calls getChatRoomMembersContact to populate member details if needed.
     * Throws on ambiguous/unknown room name.
     * @param {string} roomId - name or UserName of the room (@@...)
     * @returns {Array<{name, isRoomContact, …}>}
     */
    getRoomMembers: function (roomId) {
      var userName = WechatyBro._requireUserName(roomId)
      try {
        var injector = angular.element(document).injector()
        var contactFactory = injector.get('contactFactory')
        var room = contactFactory.getContact(userName)
        if (!room || !room.MemberList) return []

        // Fetch full member details if first member has empty NickName
        if (room.MemberList.length > 0 && !room.MemberList[0].NickName) {
          try { contactFactory.getChatRoomMembersContact(userName) } catch (e) {}
        }

        return room.MemberList.map(function (m) {
          // Expose contact name (universal identity), not room alias.
          return { name: WechatyBro._memberContactName(m, contactFactory) }
        })
      } catch (e) {
        log('getRoomMembers error:', e.message)
        return []
      }
    },

    /** Shared XHR GET → base64 helper for media download endpoints. */
    _xhrBinaryGet: function (url, callback) {
      try {
        var xhr = new XMLHttpRequest()
        xhr.open('GET', url, true)
        xhr.responseType = 'arraybuffer'
        xhr.onload = function () {
          if (xhr.status === 200) {
            var bytes = new Uint8Array(xhr.response)
            var binary = ''
            for (var i = 0; i < bytes.byteLength; i++) {
              binary += String.fromCharCode(bytes[i])
            }
            callback(btoa(binary))
          } else {
            log('binary GET failed [' + xhr.status + ']:', url.split('?')[0])
            callback(null)
          }
        }
        xhr.onerror = function () {
          log('binary GET error:', url.split('?')[0])
          callback(null)
        }
        xhr.send()
      } catch (e) {
        log('binary GET exception:', e.message)
        callback(null)
      }
    },

    downloadVoice: function (msgId, callback) {
      WechatyBro._xhrBinaryGet('/cgi-bin/mmwebwx-bin/webwxgetvoice?msgid=' + msgId + '&skey=' + encodeURIComponent(getSkey()), callback)
    },

    /** Download an image message as base64.
     *  Uses the webwxgetmsgimg endpoint with type=big for full resolution.
     *  @param {string} msgId - Message ID
     *  @param {function} callback - (base64String|null) */
    downloadImage: function (msgId, callback) {
      WechatyBro._xhrBinaryGet('/cgi-bin/mmwebwx-bin/webwxgetmsgimg?MsgID=' + msgId + '&skey=' + encodeURIComponent(getSkey()) + '&type=big', callback)
    },

    /** Download a video/microvideo message as base64 (mp4). */
    downloadVideo: function (msgId, callback) {
      WechatyBro._xhrBinaryGet('/cgi-bin/mmwebwx-bin/webwxgetvideo?msgid=' + msgId + '&skey=' + encodeURIComponent(getSkey()), callback)
    },

    /** Returns list of supported QQ-style emoji codes for use in text messages.
     *  Usage: send('claire', 'Hello! [Smile][Rose]')  */
    getSupportedEmojis: function () {
      return [
        // Chinese
        '[微笑]','[撇嘴]','[色]','[发呆]','[得意]','[流泪]','[害羞]','[闭嘴]','[睡]','[大哭]',
        '[尴尬]','[发怒]','[调皮]','[呲牙]','[惊讶]','[难过]','[酷]','[冷汗]','[抓狂]','[吐]',
        '[偷笑]','[可爱]','[白眼]','[傲慢]','[饥饿]','[困]','[惊恐]','[流汗]','[憨笑]','[大兵]',
        '[奋斗]','[咒骂]','[疑问]','[嘘]','[晕]','[折磨]','[衰]','[骷髅]','[敲打]','[再见]',
        '[擦汗]','[抠鼻]','[鼓掌]','[糗大了]','[坏笑]','[左哼哼]','[右哼哼]','[哈欠]','[鄙视]','[委屈]',
        '[快哭了]','[阴险]','[亲亲]','[吓]','[可怜]','[菜刀]','[西瓜]','[啤酒]','[篮球]','[乒乓]',
        '[咖啡]','[饭]','[猪头]','[玫瑰]','[凋谢]','[示爱]','[爱心]','[心碎]','[蛋糕]','[闪电]',
        '[炸弹]','[刀]','[足球]','[瓢虫]','[便便]','[月亮]','[太阳]','[礼物]','[拥抱]','[强]',
        '[弱]','[握手]','[胜利]','[抱拳]','[勾引]','[拳头]','[差劲]','[爱你]','[NO]','[OK]',
        '[爱情]','[飞吻]','[跳跳]','[发抖]','[怄火]','[转圈]','[磕头]','[回头]','[跳绳]','[激动]',
        '[献吻]','[左太极]','[右太极]','[嘿哈]','[捂脸]','[奸笑]','[机智]','[皱眉]','[耶]','[红包]','[鸡]',
        // English
        '[Smile]','[Grimace]','[Drool]','[Scowl]','[CoolGuy]','[Sob]','[Shy]','[Silent]','[Sleep]','[Cry]',
        '[Awkward]','[Angry]','[Tongue]','[Grin]','[Surprise]','[Frown]','[Ruthless]','[Blush]','[Scream]','[Puke]',
        '[Chuckle]','[Joyful]','[Slight]','[Smug]','[Hungry]','[Panic]','[Sweat]','[Laugh]','[Commando]','[Determined]',
        '[Scold]','[Shocked]','[Shhh]','[Dizzy]','[Tormented]','[Toasted]','[Skull]','[Hammer]','[Wave]','[Speechless]',
        '[NosePick]','[Clap]','[Shame]','[Trick]','[Yawn]','[Lookdown]','[Wronged]','[Sly]','[Kiss]','[Whimper]',
        '[Cleaver]','[Watermelon]','[Beer]','[PingPong]','[Coffee]','[Rice]','[Pig]','[Rose]','[Wilt]','[Lips]',
        '[Heart]','[BrokenHeart]','[Cake]','[Lightning]','[Bomb]','[Dagger]','[Soccer]','[Ladybug]','[Poop]','[Moon]',
        '[Sun]','[Gift]','[Hug]','[Strong]','[Shake]','[Victory]','[Admire]','[Beckon]','[Fist]','[Pinky]',
        '[Love]','[No]','[OK]','[InLove]','[Blowkiss]','[Waddle]','[Tremble]','[Twirl]','[Kotow]','[Dramatic]',
        '[Jump]','[Surrender]','[Hooray]','[Facepalm]','[Smirk]','[Smart]','[Concerned]','[Packet]','[Chicken]',
      ]
    },

    /**
     * Build an @mention string for use in messages.
     * The result can be concatenated into message text.
     * WeChat uses @DisplayName + thin space (\u2005) as the mention format.
     *
     * Usage: send(roomId, at('alice') + 'check this out')
     *        send(roomId, 'Hey ' + at('alice') + at('bob') + 'look!')
     *
     * @param {string} userId - name or UserName of user to mention
     * @param {string} [roomId] - optional room context (for DisplayName lookup)
     * @returns {string} e.g. "@Alice\u2005"
     */
    at: function (userId, roomId) {
      try {
        var injector = angular.element(document).injector()
        var contactFactory = injector.get('contactFactory')
        var memberUserName = WechatyBro._resolveUserName(userId) || userId

        // Always use the full contact's NickName (not MemberList NickName which may be localized)
        var full = contactFactory.getContact(memberUserName)

        // If roomId provided, check for DisplayName first (room-specific alias)
        if (roomId) {
          var roomUN = WechatyBro._resolveUserName(roomId) || roomId
          var room = contactFactory.getContact(roomUN)
          if (room && room.MemberList) {
            if (room.MemberList.length > 0 && !room.MemberList[0].NickName) {
              try { contactFactory.getChatRoomMembersContact(roomUN) } catch (e) {}
            }
            for (var i = 0; i < room.MemberList.length; i++) {
              if (room.MemberList[i].UserName === memberUserName) {
                var dn = cleanName(room.MemberList[i].DisplayName)
                if (dn) return '@' + dn + '\u2005'
                break
              }
            }
          }
        }

        // Use full contact's NickName (NOT RemarkName — it's private)
        var name = cleanName(full && full.NickName) || userId
        return '@' + name + '\u2005'
      } catch (e) {
        log('at error:', e.message)
        return '@' + userId + '\u2005'
      }
    },

    /**
     * Check if a message was sent by AI (has hidden watermark).
     * @param {string|object} msgOrContent - Message content string or message object with Content field
     * @returns {boolean}
     */
    isFromAI: function (msgOrContent) {
      var content = (typeof msgOrContent === 'object' && msgOrContent !== null)
        ? (msgOrContent.Content || msgOrContent.content || '') : (msgOrContent || '')
      return content.indexOf(AI_WATERMARK) !== -1
    },

    /**
     * Simulate an incoming message for testing.
     * Builds processed message data and emits directly (bypasses Angular events).
     * @param {string} from - Contact/room id or UserName
     * @param {string} content - Message text (clean, without sender prefix)
     * @param {string} [sender] - Actual sender id/UserName (for room messages)
     * @param {number} [msgType=1] - WeChat MsgType (1=text, 3=image, etc.)
     * @returns {object} The processed message data
     */
    simulateMessage: function (from, content, sender, msgType) {
      var fromUN = WechatyBro._resolveUserName(from) || from
      var senderUN = sender ? (WechatyBro._resolveUserName(sender) || sender) : null
      var isRoom = fromUN && fromUN.startsWith('@@')

      var data = {
        FromUserName: fromUN,
        ToUserName: getUserName(),
        Content: content,
        MsgType: msgType || 1,
        MsgId: 'sim_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        from: WechatyBro._eventContactName(fromUN),
        to: WechatyBro._eventContactName(getUserName()),
      }

      // Room messages: resolve sender and parse @mentions
      if (isRoom && senderUN) {
        data.sender = WechatyBro._eventContactName(senderUN)
      }

      if (isRoom && content) {
        var mentionRe = /@([^\u2005@]+)\u2005/g
        var mentionMatch
        var mentionNames = []
        while ((mentionMatch = mentionRe.exec(content)) !== null) {
          mentionNames.push(mentionMatch[1])
        }
        if (mentionNames.length) {
          try {
            var injector = angular.element(document).injector()
            var contactFactory = injector.get('contactFactory')
            var room = contactFactory.getContact(fromUN)
            var selfUserName = getUserName()
            var selfNickName = ''
            try {
              var selfContact = contactFactory.getContact(selfUserName)
              selfNickName = cleanName(selfContact && selfContact.NickName) || ''
            } catch (e) {}
            data.mentions = []
            data.mentionMe = false
            var members = (room && room.MemberList) || []
            for (var mi = 0; mi < mentionNames.length; mi++) {
              var mName = mentionNames[mi]
              var resolvedUN = null
              var memberMatch = null
              for (var ri = 0; ri < members.length; ri++) {
                var dn = cleanName(members[ri].DisplayName)
                var nn = cleanName(members[ri].NickName)
                if ((dn && dn === mName) || (nn && nn === mName)) {
                  resolvedUN = members[ri].UserName
                  memberMatch = members[ri]
                  break
                }
              }
              if (resolvedUN) {
                if (resolvedUN === selfUserName) data.mentionMe = true
                var contactName = WechatyBro._memberContactName(memberMatch, contactFactory) || mName
                data.mentions.push(contactName)
                // Rewrite WeChat wire format @<alias>\u2005 → agent format @"<contactName>"
                // so the agent reads the same identifier it would use to address them.
                data.Content = data.Content.split('@' + mName + '\u2005').join('@"' + contactName + '"')
              } else {
                data.mentions.push(mName)
              }
            }
          } catch (e) {
            log('simulateMessage mention parse error:', e.message)
          }
        }
      }

      // Emit directly (bypass Angular — no risk of interfering with WeChat)
      var typeName = MSG_TYPE_NAMES[data.MsgType] || 'unknown'
      // WechatyBro.emit('message', data)
      WechatyBro.emit('message:' + typeName, data)
      return data
    },

    send: function (to, content, watermark) {
      // Strict resolve — throws on ambiguous/unknown recipient, surfacing to the
      // caller so the agent can ask the user to disambiguate.
      var userName = WechatyBro._requireUserName(to)
      try {
        var injector = angular.element(document).injector()
        var chatFactory = injector.get('chatFactory')
        var confFactory = injector.get('confFactory')

        // Auto-convert markdown to Unicode-styled text
        var styled = mdToUnicode(content)
        // Optionally prepend AI watermark
        if (watermark) {
          // filehelper/self are bot-private channels — prefix a visible icon so
          // the entry is identifiable as bot-authored at a glance.
          var selfUserName = getUserName()
          if ((userName === 'filehelper' || (selfUserName && userName === selfUserName)) &&
              !styled.trimStart().startsWith(BOT_ICON)) {
            styled = BOT_ICON + ' ' + styled
          }
          styled = AI_WATERMARK + styled
        }

        log('send: resolved ' + to + ' -> ' + userName)
        var m = chatFactory.createMessage({
          ToUserName: userName,
          Content: styled,
          MsgType: confFactory.MSGTYPE_TEXT,
        })
        chatFactory.appendMessage(m)
        chatFactory.sendMessage(m)
        WechatyBro._trackSentMsg(m)
        return true
      } catch (e) {
        log('send error:', e.message)
        return false
      }
    },

    /**
     * Get upload parameters for Node.js-side media upload.
     * Upload must be done from Node.js to avoid CORS with file.wx.qq.com.
     * @param {string} to - name or UserName of recipient
     * @returns {object} params needed for upload (url, auth, cookies)
     */
    getUploadParams: function (to) {
      var userName = WechatyBro._requireUserName(to)
      try {
        var selfUserName = getUserName()
        var injector = angular.element(document).injector()
        var accountFactory = injector.get('accountFactory')
        var confFactory = injector.get('confFactory')

        var br = accountFactory.getBaseRequest()
        return {
          uploadUrl: confFactory.API_webwxuploadmedia,
          baseRequest: br.BaseRequest || br,
          passTicket: accountFactory.getPassticket() || '',
          fromUserName: selfUserName,
          toUserName: userName,
          webwxDataTicket: (document.cookie.match(/webwx_data_ticket=([^;]+)/) || [])[1] || '',
          skey: getSkey(),
        }
      } catch (e) {
        log('getUploadParams error:', e.message)
        return null
      }
    },
    _uploadCount: 0,

    /**
     * Send an image using a pre-uploaded MediaId (upload done from Node.js).
     * @param {string} to - name or UserName
     * @param {string} mediaId - from webwxuploadmedia response
     * @returns {boolean}
     */
    sendImageWithMediaId: function (to, mediaId) {
      var userName = WechatyBro._requireUserName(to)
      try {
        var injector = angular.element(document).injector()
        var chatFactory = injector.get('chatFactory')
        var confFactory = injector.get('confFactory')

        var m = chatFactory.createMessage({
          ToUserName: userName,
          MsgType: confFactory.MSGTYPE_IMAGE,
          MediaId: mediaId,
          Content: '',
        })
        WechatyBro._trackSentMsg(m)
        chatFactory.appendMessage(m)
        chatFactory.sendMessage(m)
        log('sendImageWithMediaId success to ' + to)
        return true
      } catch (e) {
        log('sendImageWithMediaId error:', e.message)
        return false
      }
    },

    /**
     * Send a native video message using a pre-uploaded MediaId.
     * @param {string} to - name or UserName
     * @param {string} mediaId - from webwxuploadmedia response
     * @returns {boolean}
     */
    sendVideoWithMediaId: function (to, mediaId) {
      var userName = WechatyBro._requireUserName(to)
      return new Promise(function (resolve) {
        try {
          var injector = angular.element(document).injector()
          var chatFactory = injector.get('chatFactory')
          var confFactory = injector.get('confFactory')

          var m = chatFactory.createMessage({
            ToUserName: userName,
            MsgType: confFactory.MSGTYPE_VIDEO || 43,
            MediaId: mediaId,
            Content: '',
          })
          WechatyBro._trackSentMsg(m)
          chatFactory.appendMessage(m)
          chatFactory.postVideoMessage(m)

          var startedAt = Date.now()
          var timer = setInterval(function () {
            if (m.MMStatus === confFactory.MSG_SEND_STATUS_SUCC) {
              clearInterval(timer)
              log('sendVideoWithMediaId success to ' + to)
              resolve({ sent: true, msgId: m.MsgId, localId: m.LocalID })
              return
            }
            if (m.MMStatus === confFactory.MSG_SEND_STATUS_FAIL) {
              clearInterval(timer)
              resolve({ sent: false, error: 'WeChat rejected video message' })
              return
            }
            if (Date.now() - startedAt >= 15000) {
              clearInterval(timer)
              resolve({ sent: false, error: 'video send confirmation timed out' })
            }
          }, 100)
        } catch (e) {
          log('sendVideoWithMediaId error:', e.message)
          resolve({ sent: false, error: e.message })
        }
      })
    },

    /**
     * Send a file attachment using a pre-uploaded MediaId.
     * @param {string} to - name or UserName
     * @param {string} mediaId - from webwxuploadmedia response
     * @param {string} filename - e.g. 'document.pdf'
     * @param {number} fileSize - file size in bytes
     * @returns {boolean}
     */
    sendFileWithMediaId: function (to, mediaId, filename, fileSize) {
      var userName = WechatyBro._requireUserName(to)
      try {
        var injector = angular.element(document).injector()
        var chatFactory = injector.get('chatFactory')
        var confFactory = injector.get('confFactory')

        var m = chatFactory.createMessage({
          ToUserName: userName,
          MsgType: confFactory.MSGTYPE_APP || 49,
          AppMsgType: confFactory.APPMSGTYPE_ATTACH || 6,
          MediaId: mediaId,
          Content: '',
          FileName: filename,
          FileSize: fileSize,
          Signature: '',
        })
        WechatyBro._trackSentMsg(m)
        chatFactory.appendMessage(m)
        chatFactory.sendMessage(m)
        log('sendFileWithMediaId success to ' + to + ': ' + filename)
        return true
      } catch (e) {
        log('sendFileWithMediaId error:', e.message)
        return false
      }
    },

    // === Main init ===
    init: function () {
      if (!angularIsReady()) {
        retObj.code = 503
        retObj.message = 'init() without a ready angular env'
        return retObj
      }

      if (WechatyBro.vars.initState === true) {
        retObj.code = 304
        retObj.message = 'already inited'
        return retObj
      }

      glueToAngular()
      hookMessageEvents()
      hookChatListMemory()
      installLoginPropertyTrap()
      installLogoutMethodTrap()
      watchScanReactive()
      watchLoginViaRootScope()
      watchDOMForStateChanges()
      // Restore cross-login replay cutoff from document.cookie (set by bridge)
      WechatyBro._loadLastMsgTime()

      // Check initial state
      if (window.MMCgi && window.MMCgi.isLogin) {
        doLogin('initial state')
      }

      // Heartbeat (kept — useful for liveness)
      heartBeat(true)

      WechatyBro.vars.initState = true
      log('inited (event-driven)!')

      retObj.code = 200
      retObj.message = 'WechatyBro Init Succ'
      return retObj
    },

    config(key, value){
      switch(key){
        case 'requireThumb':
          WechatyBro.requireThumb = !!value
          break
        default:
          log('set: unknown key', key)
      }
    },

    /**
     * Change a contact's remark name (备注名).
     * Uses the webwxoplog API via Angular's $http.
     * @param {string} id - name or UserName of the contact
     * @param {string} newRemark - new remark name
     * @returns {Promise<boolean>} true if successful
     */
    setRemark: function (id, newRemark) {
      var userName = WechatyBro._requireUserName(id)
      try {
        var injector = angular.element(document).injector()
        var http = injector.get('$http')
        var accountFactory = injector.get('accountFactory')

        var br = accountFactory.getBaseRequest()
        var req = br.BaseRequest || br

        return http({
          method: 'POST',
          url: '/cgi-bin/mmwebwx-bin/webwxoplog',
          params: { pass_ticket: accountFactory.getPassticket() || '' },
          data: {
            BaseRequest: req,
            CmdId: 2,
            RemarkName: newRemark,
            UserName: userName,
          },
        }).then(function (resp) {
          var ok = resp.data && resp.data.BaseResponse && resp.data.BaseResponse.Ret === 0
          if (ok) {
            log('setRemark success:', userName, '->', newRemark)
          } else {
            var msg = (resp.data && resp.data.BaseResponse && resp.data.BaseResponse.ErrMsg) || 'unknown error'
            log('setRemark failed:', userName, msg)
          }
          return !!ok
        })
      } catch (e) {
        log('setRemark error:', e.message)
        return false
      }
    },
  }

  // ==========================================================================
  // Internal: AngularJS glue
  // ==========================================================================
  function glueToAngular() {
    var injector = angular.element(document).injector()
    if (!injector) throw new Error('glueToAngular: no injector')

    WechatyBro.glue = {
      injector: injector,
      rootScope: injector.get('$rootScope'),
      appScope: angular.element('[ng-controller="appController"]').scope(),
      loginScope: angular.element('[ng-controller="loginController"]').scope(),
      accountFactory: injector.get('accountFactory'),
      chatFactory: injector.get('chatFactory'),
      contactFactory: injector.get('contactFactory'),
      chatroomFactory: injector.get('chatroomFactory'),
      confFactory: injector.get('confFactory'),
      utilFactory: injector.get('utilFactory'),
      loginFactory: injector.get('loginFactory'),
    }

    return true
  }

  // ==========================================================================
  // Signal 1: QR Barcode — reactive via $watch + MutationObserver
  // ==========================================================================
  function watchScanReactive() {
    var loginScope = WechatyBro.glue.loginScope
    if (!loginScope) {
      log('watchScanReactive: no loginScope yet, will rely on DOM observer')
      return
    }

    // AngularJS $watch — fires whenever qrcodeUrl or code changes
    var unwatchUrl = loginScope.$watch('qrcodeUrl', function (newUrl, oldUrl) {
      if (!newUrl) return
      if (WechatyBro.vars.loginState) return
      var code = +loginScope.code
      log('$watch qrcodeUrl:', oldUrl, '->', newUrl, 'code:', code)
      emitScanIfChanged(code, newUrl)
    })
    addCleanup(unwatchUrl)

    var unwatchCode = loginScope.$watch('code', function (newCode, oldCode) {
      if (WechatyBro.vars.loginState) return
      var code = +newCode
      var url = loginScope.qrcodeUrl
      if (!url) return
      log('$watch code:', oldCode, '->', newCode)
      emitScanIfChanged(code, url)
      if (code === 201 || code === 200) {
        scheduleLoginConfirmClick('loginScope.code=' + code)
      }
    })
    addCleanup(unwatchCode)

    // Watch isNeedRefresh — WeChat sets this when QR expires
    var unwatchRefresh = loginScope.$watch('isNeedRefresh', function (needRefresh) {
      if (!needRefresh) return
      log('$watch isNeedRefresh: QR expired, awaiting new QR')
    })
    addCleanup(unwatchRefresh)

    // Watch isScan — changes when phone scans the QR
    var unwatchScan = loginScope.$watch('isScan', function (isScan, wasScan) {
      if (isScan === wasScan) return
      log('$watch isScan:', wasScan, '->', isScan)
      if (isScan) {
        scheduleLoginConfirmClick('loginScope.isScan')
        WechatyBro.emit('scan', buildScanPayload(201, loginScope.qrcodeUrl, {
          userAvatar: loginScope.userAvatar,
        }))
      }
    })
    addCleanup(unwatchScan)

    // Emit initial QR if already present
    if (loginScope.qrcodeUrl) {
      emitScanIfChanged(+loginScope.code, loginScope.qrcodeUrl)
      if (+loginScope.code === 201 || +loginScope.code === 200 || loginScope.isScan) {
        scheduleLoginConfirmClick('watchScanReactive init')
      }
    }

    // Watch isAssociationLogin — when true, the "Log in" button appears
    // instead of a QR code (cookie-based auto-login prompt)
    var unwatchAssoc = loginScope.$watch('isAssociationLogin', function (isAssoc, wasAssoc) {
      if (isAssoc === wasAssoc) return
      log('$watch isAssociationLogin:', wasAssoc, '->', isAssoc)
      if (isAssoc) {
        scheduleLoginConfirmClick('isAssociationLogin')
      }
    })
    addCleanup(unwatchAssoc)

    // If association login is already showing on init, auto-click
    if (loginScope.isAssociationLogin) {
      scheduleLoginConfirmClick('isAssociationLogin init')
    }
  }

  function emitScanIfChanged(code, url) {
    if (code === WechatyBro.vars.scanCode && url === WechatyBro.vars.scanUrl) return
    WechatyBro.vars.scanCode = code
    WechatyBro.vars.scanUrl = url
    WechatyBro.emit('scan', buildScanPayload(code, url))
  }

  function scheduleLoginConfirmClick(source) {
    if (WechatyBro.vars.loginState) return

    if (WechatyBro.vars.loginConfirmTimer) {
      clearTimeout(WechatyBro.vars.loginConfirmTimer)
      WechatyBro.vars.loginConfirmTimer = null
    }

    var attempts = 0

    function attemptClick() {
      if (WechatyBro.vars.loginState) {
        WechatyBro.vars.loginConfirmTimer = null
        return
      }

      attempts += 1
      if (tryClickLoginConfirmButton(source + '#' + attempts) || attempts >= 8) {
        WechatyBro.vars.loginConfirmTimer = null
        return
      }

      WechatyBro.vars.loginConfirmTimer = setTimeout(attemptClick, 500)
    }

    WechatyBro.vars.loginConfirmTimer = setTimeout(attemptClick, 50)
  }

  function tryClickLoginConfirmButton(source) {
    if (!shouldTryLoginConfirmButton()) return false

    var now = Date.now()
    if (now - WechatyBro.vars.lastLoginConfirmClickAt < 1500) {
      return false
    }

    // Prefer calling Angular scope method directly — most reliable
    var loginScope = WechatyBro.glue.loginScope
    if (loginScope && loginScope.isAssociationLogin && typeof loginScope.associationLogin === 'function') {
      WechatyBro.vars.lastLoginConfirmClickAt = now
      log('Auto-confirm via loginScope.associationLogin() source:', source)
      try {
        loginScope.associationLogin()
        if (loginScope.$applyAsync) loginScope.$applyAsync()
        return true
      } catch (e) {
        log('associationLogin() failed:', e.message, '— falling back to DOM click')
      }
    }

    // Fallback: find and click the DOM button
    var button = findLoginConfirmButton()
    if (!button) return false

    WechatyBro.vars.lastLoginConfirmClickAt = now
    var text = getElementText(button)
    log('Auto-click login confirm button via:', source, '| text:', text)

    try {
      triggerElementClick(button)
      return true
    } catch (e) {
      log('Auto-click login confirm button failed:', e.message)
      return false
    }
  }

  function shouldTryLoginConfirmButton() {
    var loginScope = WechatyBro.glue.loginScope
    if (!loginScope || WechatyBro.vars.loginState) return false

    var code = +loginScope.code
    return code === 201 || code === 200 || !!loginScope.isScan || !!loginScope.isAssociationLogin
  }

  function findLoginConfirmButton() {
    var selectors = [
      '[ng-controller="loginController"] button',
      '[ng-controller="loginController"] a',
      '[ng-controller="loginController"] .btn',
      '.login_box button',
      '.login_box a',
      '.login_box .btn',
      '.association button',
      '.association a',
      '.association .btn',
      'button',
      'a',
      '[role="button"]',
      '.btn',
    ]

    var nodes = []
    selectors.forEach(function (selector) {
      Array.prototype.push.apply(nodes, document.querySelectorAll(selector))
    })

    var seen = []
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i]
      if (!node || seen.indexOf(node) >= 0) continue
      seen.push(node)

      if (!isVisibleElement(node)) continue

      var text = getElementText(node)
      if (!text) continue
      if (!/(登录|login|log in|进入微信|进入wechat|continue|继续|confirm|确认)/i.test(text)) continue
      if (/(退出|logout|log out|cancel|取消)/i.test(text)) continue

      return node
    }

    return null
  }

  function isVisibleElement(el) {
    if (!el || !el.getBoundingClientRect) return false
    var style = window.getComputedStyle(el)
    if (!style) return false
    if (style.display === 'none' || style.visibility === 'hidden' || +style.opacity === 0) return false
    var rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  function getElementText(el) {
    return ((el.innerText || el.textContent || el.value || '') + '').replace(/\s+/g, ' ').trim()
  }

  function triggerElementClick(el) {
    ;['mouseover', 'mousedown', 'mouseup', 'click'].forEach(function (type) {
      el.dispatchEvent(new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
      }))
    })
    if (typeof el.click === 'function') {
      el.click()
    }
  }

  // ==========================================================================
  // Signal 2: Login — Object.defineProperty trap on MMCgi.isLogin
  // ==========================================================================
  function installLoginPropertyTrap() {
    if (!window.MMCgi) {
      log('installLoginPropertyTrap: MMCgi not found, deferring')
      // Watch for MMCgi to appear
      var checkMMCgi = setInterval(function () {
        if (window.MMCgi) {
          clearInterval(checkMMCgi)
          _trapIsLogin()
        }
      }, 200)
      addCleanup(function () { clearInterval(checkMMCgi) })
      return
    }
    _trapIsLogin()
  }

  function _trapIsLogin() {
    var mmcgi = window.MMCgi
    
    // Determine actual login state — check both the property value and Angular state
    // This handles cases where a previous trap's backing value is stale
    var currentPropValue = mmcgi.isLogin
    var angularSaysLoggedIn = false
    try {
      var injector = angular.element(document).injector()
      if (injector) {
        var acc = injector.get('accountFactory')
        angularSaysLoggedIn = !!(acc && acc.getUserName && acc.getUserName())
      }
    } catch (e) {}
    
    var _isLogin = !!(currentPropValue || angularSaysLoggedIn)

    try {
      Object.defineProperty(mmcgi, 'isLogin', {
        get: function () { return _isLogin },
        set: function (v) {
          var old = _isLogin
          _isLogin = v
          log('MMCgi.isLogin trap:', old, '->', v)
          if (v && !old) {
            doLogin('MMCgi.isLogin trap')
          } else if (!v && old) {
            doLogout('MMCgi.isLogin trap')
          }
        },
        configurable: true,
        enumerable: true,
      })
      log('MMCgi.isLogin property trap installed (initial:', _isLogin, ')')
    } catch (e) {
      log('Failed to trap MMCgi.isLogin:', e.message)
    }
  }

  // ==========================================================================
  // Signal 2b: Login — $rootScope event watchers
  // ==========================================================================
  function watchLoginViaRootScope() {
    var rootScope = WechatyBro.glue.rootScope
    if (!rootScope) return

    // root:pageInit:success fires after login completes
    var off1 = rootScope.$on('root:pageInit:success', function () {
      log('rootScope event: root:pageInit:success')
      doLogin('root:pageInit:success')
    })
    addCleanup(off1)

    // newLoginPage fires on login page transitions
    var off2 = rootScope.$on('newLoginPage', function () {
      log('rootScope event: newLoginPage')
      // This indicates we're back at login page — could mean logout
      if (WechatyBro.vars.loginState) {
        doLogout('newLoginPage event')
      }
    })
    addCleanup(off2)
  }

  // ==========================================================================
  // Signal 3: Logout — monkey-patch loginFactory.loginout()
  // ==========================================================================
  function installLogoutMethodTrap() {
    var loginFactory = WechatyBro.glue.loginFactory
    if (!loginFactory || !loginFactory.loginout) {
      log('installLogoutMethodTrap: loginFactory.loginout not found')
      return
    }

    var origLoginout = loginFactory.loginout
    loginFactory.loginout = function () {
      log('loginFactory.loginout() intercepted')
      doLogout('loginFactory.loginout intercepted')
      return origLoginout.apply(this, arguments)
    }
    addCleanup(function () { loginFactory.loginout = origLoginout })
    log('loginFactory.loginout() monkey-patched')
  }

  // ==========================================================================
  // Signal 3b: DOM observer — detect login/logout page transitions
  // ==========================================================================
  function watchDOMForStateChanges() {
    // Watch for login panel appearing — covers edge cases where
    // MMCgi trap and Angular events both miss the transition.
    // Debounced to avoid false positives during page reload transitions
    // (login panel appears briefly during reload even when user stays logged in).
    var _domLogoutTimer = null

    var observer = new MutationObserver(function () {
      if (shouldTryLoginConfirmButton()) {
        tryClickLoginConfirmButton('DOM observer')
      }

      if (!WechatyBro.vars.loginState) return

      var loginPanel = document.querySelector('.login_box, .qrcode, [ng-controller="loginController"]')
      if (!loginPanel) {
        // Login panel gone — cancel any pending logout
        if (_domLogoutTimer) { clearTimeout(_domLogoutTimer); _domLogoutTimer = null }
        return
      }

      // Debounce: wait 2s to confirm it's a real logout, not a transient reload
      if (!_domLogoutTimer) {
        _domLogoutTimer = setTimeout(function () {
          _domLogoutTimer = null
          // Re-check: is the login panel still visible AND MMCgi says not logged in?
          var stillVisible = document.querySelector('.login_box, .qrcode, [ng-controller="loginController"]')
          // Also check chat area — if it's still present, the session is alive despite login panel showing
          var chatStillVisible = document.querySelector('.chat_box, #chatArea, .box_ft, [ng-controller="chatController"]')
          if (stillVisible && !window.MMCgi.isLogin && !chatStillVisible) {
            log('DOM observer: login panel confirmed after debounce — logout detected')
            doLogout('DOM observer')
            try {
              var injector = angular.element(document).injector()
              if (injector) {
                WechatyBro.glue.loginScope = angular.element('[ng-controller="loginController"]').scope()
                watchScanReactive()
              }
            } catch (e) {}
          }
        }, 2000)
      }
    })

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    })
    addCleanup(function () {
      observer.disconnect()
      if (_domLogoutTimer) clearTimeout(_domLogoutTimer)
    })

    // Also watch for QR image mutations (refresh without scope change)
    _watchQRImageMutations()
  }

  function _watchQRImageMutations() {
    // The QR image element — watch its src attribute for refreshes
    function findAndWatch() {
      var qrImg = document.querySelector('.qrcode img, .login_box img[src*="qrcode"]')
      if (!qrImg) return false

      var imgObserver = new MutationObserver(function () {
        if (WechatyBro.vars.loginState) return
        var loginScope = WechatyBro.glue.loginScope
        if (loginScope && loginScope.qrcodeUrl) {
          emitScanIfChanged(+loginScope.code, loginScope.qrcodeUrl)
        }
      })
      imgObserver.observe(qrImg, { attributes: true, attributeFilter: ['src'] })
      addCleanup(function () { imgObserver.disconnect() })
      log('QR image MutationObserver installed')
      return true
    }

    // QR image may not exist yet — use the main DOM observer to find it lazily
    if (!findAndWatch()) {
      var waitObserver = new MutationObserver(function () {
        if (findAndWatch()) {
          waitObserver.disconnect()
        }
      })
      waitObserver.observe(document.body, { childList: true, subtree: true })
      addCleanup(function () { waitObserver.disconnect() })
    }
  }

  // ==========================================================================
  // Login/Logout state transitions (de-duplicated)
  // ==========================================================================
  var _loginPending = false  // Guard against concurrent doLogin calls

  function doLogin(source, attempt) {
    if (WechatyBro.vars.loginState && attempt === undefined) {
      log('doLogin: already logged in, ignoring source:', source)
      return
    }
    // Prevent concurrent doLogin chains from different signals
    if (attempt === undefined && _loginPending) {
      log('doLogin: login already pending, ignoring source:', source)
      return
    }
    if (!attempt) { attempt = 0; _loginPending = true }

    // Bail if logout happened during retry window
    if (attempt > 0 && !window.MMCgi.isLogin) {
      log('doLogin: MMCgi.isLogin went false during retry, aborting')
      _loginPending = false
      return
    }

    var userName = getUserName()
    var user = userName && WechatyBro.getContact(userName)

    // Retry if user info not ready yet
    if ((!user?.name) && attempt < 10) {
      setTimeout(function () { doLogin(source, attempt + 1) }, 500)
      return
    }

    _loginPending = false
    if (WechatyBro.vars.loginConfirmTimer) {
      clearTimeout(WechatyBro.vars.loginConfirmTimer)
      WechatyBro.vars.loginConfirmTimer = null
    }
    WechatyBro.vars.loginState = true
    WechatyBro.vars.scanCode = null
    WechatyBro.vars.scanUrl = null
    WechatyBro.emit('login', user)

    // Start watching for contacts to be fully loaded (PYQuanPin etc.)
    waitForContactsReady()
  }

  // ==========================================================================
  // Contacts-ready detection — poll every 5s for 2 minutes after login.
  // WeChat loads contacts in batches (personal contacts first, then rooms).
  // We track the TOTAL contact count (rooms included) and rebuild the name
  // map on every change. `contacts-ready` is emitted ONCE when the count has
  // been stable for 2 consecutive checks (10s) — not on every increment.
  // ==========================================================================
  var _contactsReadyTimer = null

  function waitForContactsReady() {
    if (_contactsReadyTimer) { clearInterval(_contactsReadyTimer); _contactsReadyTimer = null }
    WechatyBro.vars.contactsReady = false

    var lastTotal = 0
    var stableChecks = 0   // consecutive checks with no count change
    var fired = false      // have we emitted contacts-ready yet?
    var startTime = Date.now()

    function check() {
      if (!WechatyBro.vars.loginState) {
        if (_contactsReadyTimer) { clearInterval(_contactsReadyTimer); _contactsReadyTimer = null }
        return
      }

      try {
        var contactFactory = WechatyBro.glue.contactFactory
        if (!contactFactory) return

        var all = contactFactory.getAllContacts()
        var contacts = Object.values(all)
        // Count ALL contacts with a UserName — rooms (@@) included.
        // Rooms never have PYQuanPin, so the old pinyin-only signal missed them.
        var total = contacts.filter(function (c) { return c.UserName }).length

        if (total !== lastTotal) {
          // Count changed → new contacts arrived. Rebuild the name map so the
          // newly-loaded contacts (rooms especially) are immediately usable.
          lastTotal = total
          stableChecks = 0
          WechatyBro._buildNameMaps()
          log('contacts loading: ' + total + ' contacts so far')
        } else if (total > 0) {
          // Count unchanged → maybe loading finished.
          stableChecks++
          if (!fired && stableChecks >= 2) {
            fired = true
            WechatyBro.vars.contactsReady = true
            log('CONTACTS READY: ' + total + ' contacts stabilized')
            WechatyBro.emit('contacts-ready', {
              total: total,
              elapsedMs: Date.now() - startTime,
            })
            restoreChatList()
          }
        }
      } catch (e) {
        log('contacts-ready check error:', e.message)
      }

      // Keep rebuilding maps even after ready (in case of late arrivals) but
      // stop polling after 2 minutes.
      if (Date.now() - startTime > 120000) {
        log('contacts-ready polling complete after 2 minutes')
        if (_contactsReadyTimer) { clearInterval(_contactsReadyTimer); _contactsReadyTimer = null }
      }
    }

    _contactsReadyTimer = setInterval(check, 5000)
    check()

    addCleanup(function () {
      if (_contactsReadyTimer) { clearInterval(_contactsReadyTimer); _contactsReadyTimer = null }
    })
  }

  function doLogout(source) {
    if (!WechatyBro.vars.loginState && !_loginPending) {
      log('doLogout: already logged out, ignoring source:', source)
      return
    }

    _loginPending = false
    if (_contactsReadyTimer) {
      clearInterval(_contactsReadyTimer)
      _contactsReadyTimer = null
    }
    WechatyBro.vars.contactsReady = false
    WechatyBro._nameToUserNames = {}
    WechatyBro._userNameToName = {}
    WechatyBro._sentMsgIds = {}
    WechatyBro._sentMessages = []
    WechatyBro._pendingSentMessages = []
    if (WechatyBro.vars.loginConfirmTimer) {
      clearTimeout(WechatyBro.vars.loginConfirmTimer)
      WechatyBro.vars.loginConfirmTimer = null
    }
    WechatyBro.vars.loginState = false
    WechatyBro.vars.scanCode = null
    WechatyBro.vars.scanUrl = null
    log('LOGOUT confirmed via:', source)
    WechatyBro.emit('logout', source)

    // After logout, re-setup scan watching since loginScope may have changed
    setTimeout(function () {
      try {
        WechatyBro.glue.loginScope = angular.element('[ng-controller="loginController"]').scope()
        watchScanReactive()
      } catch (e) {
        log('post-logout scan re-watch failed:', e.message)
      }
    }, 1000)
  }

  // ==========================================================================
  // Message events — still uses Angular $on (already event-driven)
  // ==========================================================================
  var MSG_TYPE_NAMES = {
    1: 'text', 3: 'image', 34: 'voice', 37: 'verify',
    42: 'card', 43: 'video', 47: 'emoticon', 48: 'location',
    49: 'app', 51: 'status', 62: 'microvideo',
    10000: 'system', 10002: 'recalled',
  }

  function emitTypedMessage(data) {
    // Cross-login replay suppression: skip messages at or before the previous
    // session's last-seen time (snapshot taken from the cookie at init).
    if (data.CreateTime > 0 && data.CreateTime <= WechatyBro._replayCutoff) {
      return  // replayed history message, already handled in previous session
    }
    // Track the highest CreateTime for next session and persist to cookie
    if (data.CreateTime > WechatyBro._lastMsgTime) {
      WechatyBro._lastMsgTime = data.CreateTime
      WechatyBro._saveLastMsgTime()
    }

    // Deduplicate: skip if we've already emitted this MsgId
    if (data.MsgId) {
      if (WechatyBro._seenMsgIds[data.MsgId]) return
      WechatyBro._seenMsgIds[data.MsgId] = Date.now()
      // Purge old entries if over limit
      var seenKeys = Object.keys(WechatyBro._seenMsgIds)
      if (seenKeys.length > WechatyBro._SEEN_MSG_MAX) {
        var cutoff = Date.now() - WechatyBro._SEEN_MSG_TTL
        seenKeys.forEach(function (k) {
          if (WechatyBro._seenMsgIds[k] < cutoff) delete WechatyBro._seenMsgIds[k]
        })
      }
    }
    if (data.MsgType === 1 && data.Content && data.Content.indexOf(AI_WATERMARK) !== -1) {
      return
    }
    var typeName = MSG_TYPE_NAMES[data.MsgType] || 'unknown'
    // Don't leak internal @hash UserNames — the external contract is name-only.
    // (from/to/sender are already name-only contact name strings.)
    try { delete data.FromUserName; delete data.ToUserName; delete data.ActualSender } catch (e) {}
    // WechatyBro.emit('message', data)
    WechatyBro.emit('message:' + typeName, data)
  }

  /** Handler for Angular's message:add:success.
   *
   *  `liveData` is WeChat's OWN message object. For a message the owner types
   *  in the WeChat Web UI, Angular fires this event from appendMessage()
   *  BEFORE sendMessage() serializes it for webwxsendmsg, so any change made
   *  here goes over the wire: deleting FromUserName/ToUserName made every
   *  native UI send fail (BaseResponse.Ret 1, message marked failed), and the
   *  room/mention rewrites changed what WeChat displayed. Never mutate it —
   *  annotate and emit a shallow copy instead. */
  function onMessageAdded(event, liveData) {
    // Suppress ordinary app/system/recalled wire noise and tracked AI media
    // before downloads or event emission can reach Node.
    if (!WechatyBro._shouldEmitMessage(liveData)) return
    var data = {}
    for (var key in liveData) {
      if (Object.prototype.hasOwnProperty.call(liveData, key)) data[key] = liveData[key]
    }
    data.from = WechatyBro._eventContactName(data.FromUserName)
    data.to = WechatyBro._eventContactName(data.ToUserName)

    // Room messages: FromUserName is the room, actual sender is in Content prefix
    if (data.FromUserName && data.FromUserName.startsWith('@@') && data.Content) {
      var match = data.Content.match(/^(@[a-f0-9]+):\n([\s\S]*)/)
      if (match) {
        data.sender = WechatyBro._eventContactName(match[1])
        data.Content = match[2]
      }

      // Parse @mentions from Content: @Name\u2005
      var mentionRe = /@([^\u2005@]+)\u2005/g
      var mentionMatch
      var mentions = []
      while ((mentionMatch = mentionRe.exec(data.Content)) !== null) {
        mentions.push(mentionMatch[1])
      }
      if (mentions.length) {
        try {
          var injector = angular.element(document).injector()
          var contactFactory = injector.get('contactFactory')
          var room = contactFactory.getContact(data.FromUserName)
          var selfUserName = getUserName()
          var selfNickName = ''
          try {
            var selfContact = contactFactory.getContact(selfUserName)
            selfNickName = cleanName(selfContact && selfContact.NickName) || ''
          } catch (e) {}
          data.mentions = []
          data.mentionMe = false
          var members = (room && room.MemberList) || []
          for (var mi = 0; mi < mentions.length; mi++) {
            var mName = mentions[mi]
            // Search room members by DisplayName (room alias) or NickName.
            var resolvedUN = null
            var memberMatch = null
            for (var ri = 0; ri < members.length; ri++) {
              var dn = cleanName(members[ri].DisplayName)
              var nn = cleanName(members[ri].NickName)
              if ((dn && dn === mName) || (nn && nn === mName)) {
                resolvedUN = members[ri].UserName
                memberMatch = members[ri]
                break
              }
            }
            if (!resolvedUN) {
              // Fallback: try full contact lookup by NickName
              var full = contactFactory.getContact(mName)
              if (full && full.UserName) {
                resolvedUN = full.UserName
                memberMatch = full
              }
            }
            if (resolvedUN) {
              if (resolvedUN === selfUserName) data.mentionMe = true
              // Resolve to universal contact name (friend name or global nick).
              var contactName = WechatyBro._memberContactName(memberMatch, contactFactory) || mName
              data.mentions.push(contactName)
              // Rewrite WeChat wire format @<alias>\u2005 → agent format @"<contactName>"
              // so the agent sees the same name it would use to address them.
              data.Content = data.Content.split('@' + mName + '\u2005').join('@"' + contactName + '"')
            } else {
              // Unresolved — keep original text & name as-is.
              data.mentions.push(mName)
            }
          }
        } catch (e) {
          log('mention parse error:', e.message)
        }
      }
    }

    if (data.MsgType === 34 && data.MsgId) {
      WechatyBro.downloadVoice(data.MsgId, function (base64Audio) {
        data.voiceBase64 = base64Audio
        data.voiceLength = data.VoiceLength || 0
        emitTypedMessage(data)
      })
    } else if (data.MsgType === 3 && data.MsgId) {
      WechatyBro.downloadImage(data.MsgId, function (base64Img) {
        data.imageBase64 = base64Img
        emitTypedMessage(data)
      })
    } else if ((data.MsgType === 43 || data.MsgType === 62) && data.MsgId) {
      // video / microvideo → download so cli can persist to disk
      WechatyBro.downloadVideo(data.MsgId, function (base64Video) {
        data.videoBase64 = base64Video
        emitTypedMessage(data)
      })
    } else if (data.MsgType === 47) {
      // Emoticon: expose the emoji CDN url (gif/mp4) from the message XML
      try {
        var urlMatch = unescapeContent(data.Content).match(/cdnurl="([^"]+)"/)
        if (urlMatch) data.emojiUrl = urlMatch[1]
      } catch (e) {}
      emitTypedMessage(data)
    } else if (data.MsgType === 48) {
      // Location: distill XML attrs into a readable "label (poiname)"
      try {
        var locXml = unescapeContent(data.Content)
        var poiname = '', label = ''
        var locMatch = locXml.match(/<location[^>]*poiname="([^"]*)"[^>]*label="([^"]*)"/)
        if (locMatch) { poiname = locMatch[1]; label = locMatch[2] }
        else if ((locMatch = locXml.match(/<location[^>]*label="([^"]*)"[^>]*poiname="([^"]*)"/))) {
          label = locMatch[1]; poiname = locMatch[2]
        }
        if (poiname || label) {
          data.location = label && poiname && label !== poiname ? label + ' (' + poiname + ')' : (label || poiname)
        }
      } catch (e) {}
      emitTypedMessage(data)
    } else if (data.MsgType === 42) {
      // Contact card: expose the shared contact's display name
      try {
        data.cardName = (data.RecommendInfo && data.RecommendInfo.NickName) || ''
      } catch (e) {}
      emitTypedMessage(data)
    } else {
      emitTypedMessage(data)
    }
  }
  window.WechatyBro._onMessageAdded = onMessageAdded

  // ==========================================================================
  // Conversation list memory.
  // WeChat Web builds its full chat list once, from the phone's SYNC_CONV
  // status notify (chatFactory.initChatList) right after a QR login. A page
  // reload — every service restart reloads the tab — re-runs webwxinit, which
  // returns only the ~10 most recent chats, so the list shrinks to those.
  // Remember the chat UserNames of this login (stable within one web
  // session) in localStorage, and after a reload hand the missing ones back to
  // WeChat's own initChatList(), which also batch-loads missing groups.
  // Only the local list is touched: nothing is sent or marked read.
  // ==========================================================================
  var CHAT_LIST_KEY = 'wechatBroChatList'
  var CHAT_LIST_MAX = 500
  var _chatListIds = null
  var _chatListSaveTimer = null

  function chatListSelf() {
    try { return (WechatyBro.glue.accountFactory && WechatyBro.glue.accountFactory.getUserName()) || '' } catch (e) { return '' }
  }
  function readChatListMemory() {
    try {
      var v = JSON.parse(window.localStorage.getItem(CHAT_LIST_KEY) || 'null')
      return v && typeof v.self === 'string' && Array.isArray(v.ids) ? v : null
    } catch (e) { return null }
  }
  var _chatListOwner = null
  /** This login's remembered ids; reloaded whenever the logged-in user changes. */
  function chatListIds() {
    var self = chatListSelf()
    if (_chatListIds && _chatListOwner === self) return _chatListIds
    var prior = readChatListMemory()
    _chatListOwner = self
    _chatListIds = prior && self && prior.self === self ? prior.ids.slice(0, CHAT_LIST_MAX) : []
    return _chatListIds
  }
  function saveChatListSoon() {
    if (_chatListSaveTimer) return
    _chatListSaveTimer = setTimeout(function () {
      _chatListSaveTimer = null
      var self = chatListSelf()
      if (!self) return
      try {
        window.localStorage.setItem(CHAT_LIST_KEY, JSON.stringify({ self: self, at: Date.now(), ids: chatListIds().slice(0, CHAT_LIST_MAX) }))
      } catch (e) { log('chat list memory save failed:', e.message) }
    }, 1000)
  }
  function rememberChat(id, front) {
    var self = chatListSelf()
    if (!self || typeof id !== 'string' || !id || id === self) return
    var ids = chatListIds()
    var at = ids.indexOf(id)
    if (at !== -1) { if (!front) return; ids.splice(at, 1) }
    if (front) ids.unshift(id)
    else ids.push(id)
    if (ids.length > CHAT_LIST_MAX) ids.length = CHAT_LIST_MAX
    saveChatListSoon()
  }
  // Same peer rule as chatFactory.addChatList.
  function chatPeer(entry) {
    if (!entry) return ''
    if (entry.UserName) return entry.UserName
    var self = chatListSelf()
    return entry.FromUserName === self ? entry.ToUserName : entry.FromUserName
  }
  function hookChatListMemory() {
    var chat = WechatyBro.glue.chatFactory
    if (!chat || typeof chat.initChatList !== 'function' || typeof chat.addChatList !== 'function') return false
    // Idempotent across re-injection: wrap WeChat's original functions once.
    var origInit = chat.initChatList.__wbOriginal || chat.initChatList
    var origAdd = chat.addChatList.__wbOriginal || chat.addChatList
    var wrappedInit = function (list) {
      var result = origInit.apply(this, arguments)
      try {
        var ids = String(list || '').split(',').filter(Boolean)
        if (!wrappedInit._restoring) log('initChatList: ' + ids.length + ' chats')
        ids.forEach(function (id) { rememberChat(id, false) })
      } catch (e) {}
      return result
    }
    wrappedInit.__wbOriginal = origInit
    var wrappedAdd = function (entries) {
      var result = origAdd.apply(this, arguments)
      try {
        var list = Array.isArray(entries) ? entries : (entries ? [entries] : [])
        // WeChat unshifts each entry in order, so the last one ends up first.
        list.forEach(function (entry) { rememberChat(chatPeer(entry), true) })
      } catch (e) {}
      return result
    }
    wrappedAdd.__wbOriginal = origAdd
    chat.initChatList = wrappedInit
    chat.addChatList = wrappedAdd
    addCleanup(function () {
      if (chat.initChatList === wrappedInit) chat.initChatList = origInit
      if (chat.addChatList === wrappedAdd) chat.addChatList = origAdd
    })
    WechatyBro._chatListInit = wrappedInit
    return true
  }
  /** After a reload, give WeChat back the chats this login had. */
  function restoreChatList() {
    try {
      var self = chatListSelf()
      var prior = readChatListMemory()
      if (!self || !prior || prior.self !== self || !prior.ids.length) return 0
      var chat = WechatyBro.glue.chatFactory
      var init = WechatyBro._chatListInit || chat.initChatList
      init._restoring = true
      try { init.call(chat, prior.ids.join(',')) } finally { init._restoring = false }
      log('chat list restored from memory: ' + prior.ids.length + ' chats')
      return prior.ids.length
    } catch (e) {
      log('chat list restore failed:', e.message)
      return 0
    }
  }
  window.WechatyBro._restoreChatList = restoreChatList
  window.WechatyBro._hookChatListMemory = hookChatListMemory

  function hookMessageEvents() {
    var rootScope = WechatyBro.glue.rootScope
    if (!rootScope) {
      log('hookMessageEvents: no rootScope')
      return false
    }

    var off = rootScope.$on('message:add:success', onMessageAdded)
    addCleanup(off)
    return true
  }

/** Unescape WeChat wire-format Content into real XML/text.
 *  Message Content arrives HTML-escaped (&lt;msg&gt;) with <br/> line
 *  breaks — regex parsers need the raw form. */
function unescapeContent(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}
  // ==========================================================================
  function heartBeat(firstTime) {
    var TIMEOUT = 15000
    if (firstTime && WechatyBro.vars.heartBeatTimmer) return

    WechatyBro.emit('heartbeat', 'heartbeat@browser')
    WechatyBro.vars.heartBeatTimmer = setTimeout(heartBeat, TIMEOUT)
    return TIMEOUT
  }

})()
