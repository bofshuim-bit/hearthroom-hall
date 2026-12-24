(function () {
  'use strict'

  const TOKEN_KEY = 'hearthroom_hall_token_v1'
  const $ = (selector) => document.querySelector(selector)

  const el = {
    loginView: $('#loginView'),
    loginForm: $('#loginForm'),
    loginName: $('#loginName'),
    loginPass: $('#loginPass'),
    loginError: $('#loginError'),
    mainView: $('#mainView'),
    tabs: document.querySelectorAll('.tab'),
    dmBadge: $('#dmBadge'),
    connDot: $('#connDot'),
    connText: $('#connText'),
    userbar: $('#userbar'),
    logoutBtn: $('#logoutBtn'),
    hallView: $('#hallView'),
    hallLayout: $('#hallLayout'),
    hallPanel: $('#hallPanel'),
    hallStatus: $('#hallStatus'),
    hallMessages: $('#hallMessages'),
    hallForm: $('#hallForm'),
    hallInput: $('#hallInput'),
    roomPanel: $('#roomPanel'),
    roomTitle: $('#roomTitle'),
    roomMeta: $('#roomMeta'),
    roomPlayers: $('#roomPlayers'),
    roomMessages: $('#roomMessages'),
    roomChatForm: $('#roomChatForm'),
    roomInput: $('#roomInput'),
    onlineCount: $('#onlineCount'),
    onlineList: $('#onlineList'),
    roomCreateForm: $('#roomCreateForm'),
    roomNameInput: $('#roomNameInput'),
    roomList: $('#roomList'),
    dmView: $('#dmView'),
    dmLayout: $('#dmLayout'),
    friendRequests: $('#friendRequests'),
    friendList: $('#friendList'),
    groupCreateForm: $('#groupCreateForm'),
    groupNameInput: $('#groupNameInput'),
    groupList: $('#groupList'),
    onlineCandidates: $('#onlineCandidates'),
    dmEmpty: $('#dmEmpty'),
    dmThread: $('#dmThread'),
    dmBack: $('#dmBack'),
    dmHeader: $('#dmHeader'),
    dmInvitePanel: $('#dmInvitePanel'),
    dmMessages: $('#dmMessages'),
    dmForm: $('#dmForm'),
    dmInput: $('#dmInput'),
    meView: $('#meView'),
    meCard: $('#meCard'),
    profileForm: $('#profileForm'),
    profileTag: $('#profileTag'),
    profileColor: $('#profileColor'),
    avatarFile: $('#avatarFile'),
    avatarReset: $('#avatarReset'),
    avatarStatus: $('#avatarStatus'),
    toasts: $('#toasts')
  }

  const state = {
    token: readToken(),
    user: null,
    ws: null,
    connected: false,
    loggingOut: false,
    authFailed: false,
    reconnectTimer: null,
    activeTab: 'hall',
    hallMsgs: [],
    rooms: [],
    onlineUsers: [],
    onlineCount: 0,
    onlineListLimit: 200,
    social: emptySocial(),
    room: null,
    activeThread: null,
    dmHistory: {},
    dmLoaded: {},
    dmLoading: {},
    unreadDm: {},
    unreadGroup: {},
    awaitingProfileSave: false
  }

  function emptySocial() {
    return { friends: [], incoming: [], outgoing: [], groups: [] }
  }

  function normalizeSocial(social) {
    const value = social && typeof social === 'object' ? social : {}
    return {
      friends: Array.isArray(value.friends) ? value.friends : [],
      incoming: Array.isArray(value.incoming) ? value.incoming : [],
      outgoing: Array.isArray(value.outgoing) ? value.outgoing : [],
      groups: (Array.isArray(value.groups) ? value.groups : []).map((group) => ({
        ...group,
        members: Array.isArray(group.members) ? group.members : [],
        messages: Array.isArray(group.messages) ? group.messages : []
      }))
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
    ))
  }

  function safeColor(value) {
    return /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? value : '#e7c47c'
  }

  function initialOf(name) {
    const chars = Array.from(String(name || '?').trim())
    return chars.length ? chars[0] : '?'
  }

  function avatarMarkup(user, extraClass = '') {
    if (!user || !user.id) return ''
    const image = user.avatarV
      ? `<img data-avatar="1" src="/api/avatar/${encodeURIComponent(user.id)}?v=${encodeURIComponent(user.avatarV)}" alt="" loading="lazy">`
      : ''
    return `<span class="avatar ${extraClass}" style="--av:${safeColor(user.color)}">${escapeHtml(initialOf(user.name))}${image}</span>`
  }

  function formatTime(ts) {
    const date = new Date(Number(ts))
    if (Number.isNaN(date.getTime())) return ''
    const now = new Date()
    const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    if (date.toDateString() === now.toDateString()) return time
    return `${date.getMonth() + 1}/${date.getDate()} ${time}`
  }

  function readToken() {
    try { return localStorage.getItem(TOKEN_KEY) || '' } catch { return '' }
  }

  function setToken(token) {
    state.token = token || ''
    try {
      if (state.token) localStorage.setItem(TOKEN_KEY, state.token)
      else localStorage.removeItem(TOKEN_KEY)
    } catch {}
  }

  function isOnline(uid) {
    return state.onlineUsers.some((user) => user.id === uid)
  }

  function onlineUser(uid) {
    return state.onlineUsers.find((user) => user.id === uid) || null
  }

  function relationOf(uid) {
    if (state.social.friends.some((user) => user.id === uid)) return 'friend'
    if (state.social.outgoing.some((user) => user.id === uid)) return 'outgoing'
    if (state.social.incoming.some((user) => user.id === uid)) return 'incoming'
    return 'none'
  }

  function findFriend(uid) {
    return state.social.friends.find((user) => user.id === uid) || null
  }

  function findGroup(groupId) {
    return state.social.groups.find((group) => group.id === groupId) || null
  }

  function isThreadActive(type, id) {
    return state.activeTab === 'dm' && state.activeThread && state.activeThread.type === type && state.activeThread.id === id
  }

  function toast(message, isError = false) {
    const node = document.createElement('div')
    node.className = 'toast' + (isError ? ' error' : '')
    node.textContent = message
    el.toasts.appendChild(node)
    setTimeout(() => node.remove(), 3600)
  }

  function updateConnectionUi() {
    el.connDot.classList.toggle('online', state.connected)
    if (state.connected) el.connText.textContent = '已连接'
  }

  function setConnection(connected, label) {
    state.connected = connected
    updateConnectionUi()
    if (label) el.connText.textContent = label
  }

  function sendWs(message) {
    if (!state.ws || state.ws.readyState !== 1 || !state.connected) {
      toast('还没有连上大厅，请稍候', true)
      return false
    }
    try {
      state.ws.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  async function requestJson(path, { method = 'GET', body, token = state.token } = {}) {
    const headers = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (token) headers.authorization = 'Bearer ' + token
    let response
    try {
      response = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      })
    } catch {
      throw new Error('连接服务器失败，请稍后再试')
    }
    const data = await response.json().catch(() => null)
    if (!response.ok || !data || data.ok === false) {
      throw new Error((data && (data.error || data.message)) || ('请求失败（' + response.status + '）'))
    }
    return data
  }

  function showLogin(message = '') {
    el.loginView.hidden = false
    el.mainView.hidden = true
    el.loginError.textContent = message
  }

  function showMain() {
    el.loginView.hidden = true
    el.mainView.hidden = false
    el.loginError.textContent = ''
  }

  function clearSessionData() {
    state.user = null
    state.hallMsgs = []
    state.rooms = []
    state.onlineUsers = []
    state.onlineCount = 0
    state.onlineListLimit = 200
    state.social = emptySocial()
    state.room = null
    state.activeThread = null
    state.activeTab = 'hall'
    state.dmHistory = {}
    state.dmLoaded = {}
    state.dmLoading = {}
    state.unreadDm = {}
    state.unreadGroup = {}
    state.awaitingProfileSave = false
    state.connected = false
  }

  // ---------- connection ----------

  function scheduleReconnect() {
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer)
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null
      connect()
    }, 1500)
  }

  function connect() {
    if (!state.token) {
      showLogin()
      return
    }
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer)
      state.reconnectTimer = null
    }
    if (state.ws) {
      const previous = state.ws
      state.ws = null
      previous.onclose = null
      try { previous.close() } catch {}
    }
    state.connected = false
    updateConnectionUi()
    el.connText.textContent = '连接中…'

    let ws
    try {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws')
    } catch {
      el.connText.textContent = '连接失败'
      scheduleReconnect()
      return
    }
    state.ws = ws
    ws.onopen = () => {
      if (state.ws !== ws) return
      try { ws.send(JSON.stringify({ type: 'auth', token: state.token, compact: true })) } catch {}
    }
    ws.onmessage = (event) => {
      if (state.ws !== ws) return
      let message
      try { message = JSON.parse(event.data) } catch { return }
      handleMessage(message)
    }
    ws.onerror = () => {}
    ws.onclose = (event) => {
      if (state.ws !== ws) return
      state.ws = null
      state.connected = false
      updateConnectionUi()
      el.connText.textContent = '未连接'
      if (state.loggingOut) return
      if (state.authFailed || event.code === 4001 || event.code === 4002) {
        const reason = event.code === 4002 ? '你的账号已在另一个页面打开大厅。' : '登录已失效，请重新登录。'
        state.authFailed = false
        setToken('')
        clearSessionData()
        showLogin(reason)
        return
      }
      if (state.token) {
        el.connText.textContent = '重连中…'
        scheduleReconnect()
      } else {
        clearSessionData()
        showLogin()
      }
    }
  }

  function handleMessage(message) {
    if (!message || typeof message.type !== 'string') return
    switch (message.type) {
      case 'auth:ok':
        onAuthenticated(message)
        break
      case 'presence':
        state.onlineUsers = Array.isArray(message.onlineUsers) ? message.onlineUsers : []
        state.onlineCount = Number.isFinite(message.onlineCount) ? message.onlineCount : state.onlineUsers.length
        renderOnlineList()
        if (state.activeTab === 'dm') renderDm()
        break
      case 'presence:delta': {
        const joined = Array.isArray(message.joined) ? message.joined : []
        const leftIds = Array.isArray(message.left) ? message.left : []
        if (state.onlineListLimit !== 0) {
          for (const user of joined) {
            if (!user || !user.id || state.onlineUsers.some((item) => item.id === user.id)) continue
            if (state.onlineListLimit === null || state.onlineUsers.length < state.onlineListLimit) {
              state.onlineUsers.push(user)
            }
          }
          if (leftIds.length) {
            const left = new Set(leftIds)
            state.onlineUsers = state.onlineUsers.filter((user) => !left.has(user.id))
          }
        }
        if (Number.isFinite(message.onlineCount)) {
          state.onlineCount = message.onlineCount
        } else {
          state.onlineCount = Math.max(0, state.onlineCount + joined.length - leftIds.length)
        }
        renderOnlineList()
        if (state.activeTab === 'dm') renderDm()
        break
      }
      case 'hall:msg':
        if (message.message) state.hallMsgs.push(message.message)
        if (state.activeTab === 'hall' && !state.room) renderHallMessages()
        break
      case 'room:list':
        state.rooms = Array.isArray(message.rooms) ? message.rooms : []
        renderRoomList()
        break
      case 'room:state':
        state.room = message.room || null
        if (state.activeTab === 'hall') renderHall()
        break
      case 'room:left':
        if (state.room && message.roomId === state.room.id) {
          state.room = null
          if (state.activeTab === 'hall') renderHall()
        }
        break
      case 'room:chat':
        if (state.room && message.roomId === state.room.id && message.message) {
          const chats = state.room.chats || []
          if (!chats.some((item) => item.id === message.message.id)) chats.push(message.message)
          state.room.chats = chats
          if (state.activeTab === 'hall') renderRoomMessages()
        }
        break
      case 'profile:updated':
        handleProfileUpdated(message.user)
        break
      case 'social:snapshot':
        state.social = normalizeSocial(message.social)
        if (state.activeThread) {
          const valid = state.activeThread.type === 'dm'
            ? findFriend(state.activeThread.id)
            : findGroup(state.activeThread.id)
          if (!valid) state.activeThread = null
        }
        renderOnlineList()
        renderDm()
        updateBadges()
        break
      case 'dm:history':
        state.dmHistory[message.with] = Array.isArray(message.messages) ? message.messages : []
        state.dmLoaded[message.with] = true
        state.dmLoading[message.with] = false
        if (state.activeThread && state.activeThread.type === 'dm' && state.activeThread.id === message.with) renderDm()
        break
      case 'dm:msg':
        handleDmMessage(message.message)
        break
      case 'group:msg':
        handleGroupMessage(message.id, message.message)
        break
      case 'group:removed':
        state.social.groups = state.social.groups.filter((group) => group.id !== message.id)
        if (state.activeThread && state.activeThread.type === 'group' && state.activeThread.id === message.id) state.activeThread = null
        delete state.unreadGroup[message.id]
        renderDm()
        updateBadges()
        break
      case 'error':
        if (message.code === 'auth_failed') {
          state.authFailed = true
        } else if (message.code !== 'unknown') {
          toast(message.message || '操作失败', true)
        }
        break
      default:
        break
    }
  }

  function onAuthenticated(message) {
    state.user = message.user
    state.hallMsgs = Array.isArray(message.hallMsgs) ? message.hallMsgs : []
    state.rooms = Array.isArray(message.rooms) ? message.rooms : []
    state.onlineUsers = Array.isArray(message.onlineUsers) ? message.onlineUsers : []
    state.onlineCount = Number.isFinite(message.onlineCount) ? message.onlineCount : state.onlineUsers.length
    state.onlineListLimit = message.compact
      ? (Number.isFinite(message.onlineListLimit) ? message.onlineListLimit : 200)
      : null
    state.social = normalizeSocial(message.social)
    state.room = message.room || null
    state.dmHistory = {}
    state.dmLoaded = {}
    state.dmLoading = {}
    state.unreadDm = {}
    state.unreadGroup = {}
    state.authFailed = false
    state.connected = true
    updateConnectionUi()
    el.connText.textContent = '已连接'
    showMain()
    renderHeader()
    if (state.activeThread) {
      const valid = state.activeThread.type === 'dm'
        ? findFriend(state.activeThread.id)
        : findGroup(state.activeThread.id)
      if (!valid) state.activeThread = null
    }
    if (state.activeThread && state.activeThread.type === 'dm') {
      state.dmLoading[state.activeThread.id] = true
      sendWs({ type: 'dm:open', with: state.activeThread.id })
    }
    activateTab(state.activeTab || 'hall')
  }

  // ---------- rendering ----------

  function updateBadges() {
    let total = state.social.incoming.length
    for (const value of Object.values(state.unreadDm)) total += value
    for (const value of Object.values(state.unreadGroup)) total += value
    el.dmBadge.hidden = total <= 0
    el.dmBadge.textContent = total > 99 ? '99+' : String(total)
  }

  function activateTab(tab) {
    if (!['hall', 'dm', 'me'].includes(tab)) tab = 'hall'
    state.activeTab = tab
    el.tabs.forEach((button) => button.classList.toggle('active', button.dataset.tab === tab))
    el.hallView.hidden = tab !== 'hall'
    el.dmView.hidden = tab !== 'dm'
    el.meView.hidden = tab !== 'me'
    if (tab === 'hall') renderHall()
    else if (tab === 'dm') renderDm()
    else {
      renderMeCard()
      populateProfileForm()
    }
    updateBadges()
  }

  function renderHeader() {
    if (!state.user) {
      el.userbar.innerHTML = ''
      return
    }
    el.userbar.innerHTML = avatarMarkup(state.user, 'avatar-sm') +
      '<span class="user-name">' + escapeHtml(state.user.name) + '</span>'
  }

  function renderHall() {
    if (!state.user) return
    el.hallLayout.classList.toggle('in-room', !!state.room)
    el.hallStatus.textContent = '大厅频道 · 文字与房间'
    if (state.room) {
      el.hallPanel.hidden = true
      el.roomPanel.hidden = false
      renderRoom()
    } else {
      el.roomPanel.hidden = true
      el.hallPanel.hidden = false
      renderHallMessages()
    }
    renderOnlineList()
    renderRoomList()
  }

  function messageHtml(message) {
    const self = state.user && message.from === state.user.id
    const name = self ? '我' : (message.name || '玩家')
    return '<div class="message' + (self ? ' self' : '') + '">' +
      '<div class="message-meta">' + escapeHtml(name) + ' · ' + escapeHtml(formatTime(message.ts)) + '</div>' +
      '<div class="message-text">' + escapeHtml(message.text) + '</div>' +
      '</div>'
  }

  function fillMessages(container, messages, emptyText) {
    if (!Array.isArray(messages) || !messages.length) {
      container.innerHTML = '<div class="empty">' + escapeHtml(emptyText) + '</div>'
      return
    }
    container.innerHTML = messages.map(messageHtml).join('')
    container.scrollTop = container.scrollHeight
  }

  function renderHallMessages() {
    fillMessages(el.hallMessages, state.hallMsgs, '还没有人说话，先来一条吧。')
  }

  function renderRoomMessages() {
    fillMessages(el.roomMessages, state.room ? (state.room.chats || []) : [], '房间里还没有消息。')
  }

  function renderRoom() {
    const room = state.room
    if (!room) return
    el.roomTitle.textContent = room.name || '房间'
    el.roomMeta.textContent = '房主 ' + (room.ownerName || '') + ' · ' + (room.players || []).length + '/' + (room.maxPlayers || 12) + ' 人'
    el.roomPlayers.innerHTML = (room.players || []).map((player) => {
      const tags = []
      if (player.id === room.ownerId) tags.push('房主')
      if (state.user && player.id === state.user.id) tags.push('我')
      return '<span class="player-chip">' + avatarMarkup(player, 'avatar-sm') +
        '<span>' + escapeHtml(player.name) + '</span>' +
        (tags.length ? '<span class="player-tag">' + escapeHtml(tags.join(' · ')) + '</span>' : '') +
        '</span>'
    }).join('')
    renderRoomMessages()
  }

  function renderOnlineList() {
    if (!state.user) return
    const list = state.onlineUsers.slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'))
    const total = Number.isFinite(state.onlineCount) ? state.onlineCount : list.length
    el.onlineCount.textContent = total ? total + ' 人' + (list.length < total ? ' · 显示 ' + list.length : '') : ''
    if (!list.length) {
      el.onlineList.innerHTML = '<div class="empty">' + (total ? '在线 ' + total + ' 人（名单未显示）' : '暂无在线玩家') + '</div>'
      return
    }
    el.onlineList.innerHTML = list.map((user) => {
      const self = state.user && user.id === state.user.id
      let actions = ''
      if (!self) {
        const relation = relationOf(user.id)
        if (relation === 'friend') {
          actions = '<button type="button" class="link-btn" data-action="open-dm" data-id="' + escapeHtml(user.id) + '">私聊</button>'
        } else if (relation === 'incoming') {
          actions = '<button type="button" class="link-btn" data-action="friend-accept" data-id="' + escapeHtml(user.id) + '">同意</button>' +
            '<button type="button" class="link-btn" data-action="friend-decline" data-id="' + escapeHtml(user.id) + '">忽略</button>'
        } else if (relation === 'outgoing') {
          actions = '<span class="online-tag">已申请</span>'
        } else {
          actions = '<button type="button" class="link-btn" data-action="friend-request" data-id="' + escapeHtml(user.id) + '">加好友</button>'
        }
      }
      return '<div class="online-row">' + avatarMarkup(user, 'avatar-sm') +
        '<span class="online-name">' + escapeHtml(user.name) + (self ? ' <span class="online-tag">我</span>' : '') + '</span>' +
        '<span class="online-actions">' + actions + '</span>' +
        '</div>'
    }).join('')
  }

  function renderRoomList() {
    if (!state.rooms.length) {
      el.roomList.innerHTML = '<div class="empty">还没有房间，创建一个吧。</div>'
      return
    }
    el.roomList.innerHTML = state.rooms.map((room) => {
      const count = Number(room.playerCount != null ? room.playerCount : (room.players || []).length)
      const full = count >= Number(room.maxPlayers || 12)
      let label = '加入'
      let disabled = false
      if (state.room) {
        label = '已在房间'
        disabled = true
      } else if (room.phase !== 'lobby') {
        label = '进行中'
        disabled = true
      } else if (full) {
        label = '已满'
        disabled = true
      }
      return '<div class="room-card">' +
        '<div><div class="room-card-title">' + escapeHtml(room.name) + '</div>' +
        '<div class="room-card-sub">房主 ' + escapeHtml(room.ownerName || '') + ' · ' + count + '/' + escapeHtml(room.maxPlayers || 12) + ' 人</div></div>' +
        '<button type="button" class="btn ' + (disabled ? 'ghost' : 'primary') + ' small" data-action="join-room" data-id="' + escapeHtml(room.id) + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>' +
        '</div>'
    }).join('')
  }

  function renderDmSidebar() {
    const incoming = state.social.incoming
    if (!incoming.length) {
      el.friendRequests.hidden = true
      el.friendRequests.innerHTML = ''
    } else {
      el.friendRequests.hidden = false
      el.friendRequests.innerHTML = '<div class="side-head"><h3>好友申请</h3><span class="muted">' + incoming.length + '</span></div>' +
        incoming.map((user) => '<div class="request-row">' + avatarMarkup(user, 'avatar-sm') +
          '<div class="request-main"><div class="request-name">' + escapeHtml(user.name) + '</div><div class="request-sub">' + escapeHtml(user.tag || '想加你为好友') + '</div></div>' +
          '<button type="button" class="link-btn" data-action="friend-accept" data-id="' + escapeHtml(user.id) + '">同意</button>' +
          '<button type="button" class="link-btn danger" data-action="friend-decline" data-id="' + escapeHtml(user.id) + '">忽略</button>' +
          '</div>').join('')
    }

    if (!state.social.friends.length) {
      el.friendList.innerHTML = '<div class="empty">还没有好友。在大厅里加一个吧。</div>'
    } else {
      el.friendList.innerHTML = state.social.friends.map((user) => {
        const active = state.activeThread && state.activeThread.type === 'dm' && state.activeThread.id === user.id
        const unread = state.unreadDm[user.id] || 0
        return '<button type="button" class="thread-item' + (active ? ' active' : '') + '" data-action="open-dm" data-id="' + escapeHtml(user.id) + '">' +
          avatarMarkup(user, 'avatar-sm') +
          '<span class="thread-main"><span class="thread-name">' + escapeHtml(user.name) + '</span>' +
          '<span class="thread-sub"><span class="online-dot' + (isOnline(user.id) ? ' on' : '') + '" style="display:inline-block;margin-right:4px"></span>' + (isOnline(user.id) ? '在线' : '离线') + '</span></span>' +
          (unread ? '<span class="unread-dot">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
          '</button>'
      }).join('')
    }

    if (!state.social.groups.length) {
      el.groupList.innerHTML = '<div class="empty">还没有群聊。</div>'
    } else {
      el.groupList.innerHTML = state.social.groups.map((group) => {
        const active = state.activeThread && state.activeThread.type === 'group' && state.activeThread.id === group.id
        const unread = state.unreadGroup[group.id] || 0
        return '<button type="button" class="thread-item' + (active ? ' active' : '') + '" data-action="open-group" data-id="' + escapeHtml(group.id) + '">' +
          '<span class="avatar avatar-sm" style="--av:#7fb1d9">' + escapeHtml(initialOf(group.name)) + '</span>' +
          '<span class="thread-main"><span class="thread-name">' + escapeHtml(group.name) + '</span>' +
          '<span class="thread-sub">' + group.members.length + ' 人 · 群主 ' + escapeHtml(group.ownerName || '') + '</span></span>' +
          (unread ? '<span class="unread-dot">' + (unread > 99 ? '99+' : unread) + '</span>' : '') +
          '</button>'
      }).join('')
    }

    const candidates = state.onlineUsers.filter((user) => user.id !== state.user.id && relationOf(user.id) === 'none')
    if (!candidates.length) {
      el.onlineCandidates.hidden = true
      el.onlineCandidates.innerHTML = ''
    } else {
      el.onlineCandidates.hidden = false
      el.onlineCandidates.innerHTML = '<div class="side-head"><h3>在线玩家</h3></div>' +
        candidates.map((user) => '<div class="online-row">' + avatarMarkup(user, 'avatar-sm') +
          '<span class="online-name">' + escapeHtml(user.name) + '</span>' +
          '<button type="button" class="link-btn" data-action="friend-request" data-id="' + escapeHtml(user.id) + '">加好友</button></div>').join('')
    }
  }

  function dmHeaderHtml(friend) {
    return '<div class="dm-title-wrap">' + avatarMarkup(friend, 'avatar-sm') +
      '<div><div class="dm-title">' + escapeHtml(friend.name) + '</div>' +
      '<div class="dm-sub">' + (isOnline(friend.id) ? '在线' : '离线') + (friend.tag ? ' · ' + escapeHtml(friend.tag) : '') + '</div></div></div>' +
      '<div class="dm-actions"><button type="button" class="btn ghost small" data-action="friend-remove" data-id="' + escapeHtml(friend.id) + '">删除好友</button></div>'
  }

  function groupHeaderHtml(group) {
    const owner = state.user && state.user.id === group.ownerId
    const actions = owner
      ? '<button type="button" class="btn ghost small" data-action="group-rename" data-id="' + escapeHtml(group.id) + '">改名</button>' +
        '<button type="button" class="btn ghost small" data-action="group-disband" data-id="' + escapeHtml(group.id) + '">解散</button>'
      : '<button type="button" class="btn ghost small" data-action="group-leave" data-id="' + escapeHtml(group.id) + '">退出</button>'
    return '<div class="dm-title-wrap"><span class="avatar avatar-sm" style="--av:#7fb1d9">' + escapeHtml(initialOf(group.name)) + '</span>' +
      '<div><div class="dm-title">' + escapeHtml(group.name) + '</div>' +
      '<div class="dm-sub">' + group.members.length + ' 人 · 群主 ' + escapeHtml(group.ownerName || '') + '</div></div></div>' +
      '<div class="dm-actions">' + actions + '</div>'
  }

  function renderInvitePanel(group) {
    if (!group || !state.user || group.ownerId !== state.user.id) {
      el.dmInvitePanel.hidden = true
      el.dmInvitePanel.innerHTML = ''
      return
    }
    const memberIds = new Set(group.members.map((member) => member.id))
    const candidates = state.social.friends.filter((friend) => !memberIds.has(friend.id))
    el.dmInvitePanel.hidden = false
    if (!candidates.length) {
      el.dmInvitePanel.innerHTML = '<span class="invite-label">邀请好友：</span><span class="muted">没有可邀请的好友</span>'
      return
    }
    el.dmInvitePanel.innerHTML = '<span class="invite-label">邀请好友：</span><div class="invite-row">' +
      candidates.map((friend) => '<button type="button" class="btn ghost small" data-action="group-invite" data-group-id="' +
        escapeHtml(group.id) + '" data-id="' + escapeHtml(friend.id) + '">+ ' + escapeHtml(friend.name) + '</button>').join('') +
      '</div>'
  }

  function renderDm() {
    if (!state.user) return
    renderDmSidebar()
    const thread = state.activeThread
    el.dmLayout.classList.toggle('has-thread', !!thread)
    if (!thread) {
      el.dmEmpty.hidden = false
      el.dmThread.hidden = true
      el.dmHeader.innerHTML = ''
      el.dmMessages.innerHTML = ''
      el.dmInvitePanel.hidden = true
      return
    }
    if (thread.type === 'dm') {
      const friend = findFriend(thread.id)
      if (!friend) {
        state.activeThread = null
        renderDm()
        return
      }
      el.dmEmpty.hidden = true
      el.dmThread.hidden = false
      el.dmHeader.innerHTML = dmHeaderHtml(friend)
      renderInvitePanel(null)
      const messages = state.dmHistory[friend.id] || []
      if (state.dmLoading[friend.id] && !messages.length) {
        el.dmMessages.innerHTML = '<div class="empty">正在加载历史消息…</div>'
      } else {
        fillMessages(el.dmMessages, messages, '还没有消息，打个招呼吧。')
      }
      el.dmInput.placeholder = '给 ' + friend.name + ' 发消息…'
      return
    }
    const group = findGroup(thread.id)
    if (!group) {
      state.activeThread = null
      renderDm()
      return
    }
    el.dmEmpty.hidden = true
    el.dmThread.hidden = false
    el.dmHeader.innerHTML = groupHeaderHtml(group)
    renderInvitePanel(group)
    fillMessages(el.dmMessages, group.messages || [], '群里还没有消息。')
    el.dmInput.placeholder = '在「' + group.name + '」里发消息…'
  }

  function renderMeCard() {
    if (!state.user) return
    const user = state.user
    el.meCard.innerHTML = '<div class="profile-head">' + avatarMarkup(user, 'avatar-lg') +
      '<div><div class="profile-name">' + escapeHtml(user.name) + '</div>' +
      '<div class="profile-tag">' + (user.tag ? escapeHtml(user.tag) : '还没有个性签名') + '</div></div></div>' +
      '<div class="profile-meta"><span>状态：' + (isOnline(user.id) ? '在线' : '离线') + '</span><span>这是自带演示客户端；卡片可以用自己的前端接入同一套服务端。</span></div>'
  }

  function populateProfileForm() {
    if (!state.user) return
    el.profileTag.value = state.user.tag || ''
    el.profileColor.value = /^#[0-9a-fA-F]{6}$/.test(String(state.user.color || '')) ? state.user.color : '#e7c47c'
    el.avatarStatus.textContent = ''
  }

  // ---------- events and actions ----------

  function openThread(type, id) {
    if (!id) return
    state.activeThread = { type, id }
    el.dmInput.value = ''
    if (type === 'dm') {
      delete state.unreadDm[id]
      if (!state.dmLoaded[id]) {
        if (!Array.isArray(state.dmHistory[id])) state.dmHistory[id] = []
        state.dmLoading[id] = true
        sendWs({ type: 'dm:open', with: id })
      }
    } else {
      delete state.unreadGroup[id]
    }
    el.hallView.hidden = true
    el.meView.hidden = true
    el.dmView.hidden = false
    el.hallView.hidden = true
    el.tabs.forEach((button) => button.classList.toggle('active', button.dataset.tab === 'dm'))
    state.activeTab = 'dm'
    renderDm()
    updateBadges()
  }

  function handleProfileUpdated(user) {
    if (!user) return
    for (let i = 0; i < state.onlineUsers.length; i += 1) {
      if (state.onlineUsers[i].id === user.id) {
        state.onlineUsers[i] = { ...state.onlineUsers[i], ...user, online: true }
      }
    }
    const isSelf = state.user && user.id === state.user.id
    if (isSelf) {
      state.user = { ...state.user, ...user }
      renderHeader()
      if (state.activeTab === 'me') renderMeCard()
      if (state.awaitingProfileSave) {
        state.awaitingProfileSave = false
        toast('资料已更新')
      }
    }
    renderOnlineList()
    if (state.activeTab === 'dm') renderDm()
  }

  function handleDmMessage(message) {
    if (!message || !state.user) return
    const self = message.from === state.user.id
    const peer = self ? message.to : message.from
    if (!peer) return
    if (!Array.isArray(state.dmHistory[peer])) state.dmHistory[peer] = []
    if (!state.dmHistory[peer].some((item) => item.id === message.id)) state.dmHistory[peer].push(message)
    const active = isThreadActive('dm', peer)
    if (!active && !self) {
      state.unreadDm[peer] = (state.unreadDm[peer] || 0) + 1
      toast('收到新的私聊消息')
    }
    if (state.activeTab === 'dm') renderDm()
    updateBadges()
  }

  function handleGroupMessage(groupId, message) {
    if (!message || !state.user) return
    const group = findGroup(groupId)
    if (!group) return
    if (!group.messages.some((item) => item.id === message.id)) group.messages.push(message)
    const active = isThreadActive('group', groupId)
    if (!active && message.from !== state.user.id) {
      state.unreadGroup[groupId] = (state.unreadGroup[groupId] || 0) + 1
      toast('收到新的群聊消息')
    }
    if (state.activeTab === 'dm') renderDm()
    updateBadges()
  }

  function handleMainClick(event) {
    const button = event.target.closest('button')
    if (!button) return
    if (button.dataset.tab) {
      activateTab(button.dataset.tab)
      return
    }
    if (button.id === 'logoutBtn') {
      logout()
      return
    }
    if (button.id === 'dmBack') {
      state.activeThread = null
      renderDm()
      return
    }
    if (button.id === 'avatarReset') {
      removeAvatar()
      return
    }
    const action = button.dataset.action
    if (!action) return
    const id = button.dataset.id || ''
    if (action === 'leave-room') {
      if (state.room) sendWs({ type: 'room:leave', id: state.room.id })
      return
    }
    if (action === 'join-room') {
      sendWs({ type: 'room:join', id })
      return
    }
    if (action === 'friend-request') {
      sendWs({ type: 'friend:request', to: id })
      return
    }
    if (action === 'friend-accept') {
      sendWs({ type: 'friend:accept', from: id })
      return
    }
    if (action === 'friend-decline') {
      sendWs({ type: 'friend:decline', from: id })
      return
    }
    if (action === 'friend-remove') {
      if (window.confirm('确定删除这位好友吗？')) sendWs({ type: 'friend:remove', id })
      return
    }
    if (action === 'open-dm') {
      openThread('dm', id)
      return
    }
    if (action === 'open-group') {
      openThread('group', id)
      return
    }
    if (action === 'group-invite') {
      sendWs({ type: 'group:invite', id: button.dataset.groupId || '', uid: id })
      return
    }
    if (action === 'group-rename') {
      const group = findGroup(id)
      if (!group) return
      const name = window.prompt('新的群名称', group.name)
      if (name && name.trim()) sendWs({ type: 'group:rename', id, name: name.trim() })
      return
    }
    if (action === 'group-disband') {
      if (window.confirm('确定解散这个群聊吗？')) sendWs({ type: 'group:disband', id })
      return
    }
    if (action === 'group-leave') {
      if (window.confirm('确定退出这个群聊吗？')) {
        state.activeThread = null
        sendWs({ type: 'group:leave', id })
      }
    }
  }

  function handleSubmit(event) {
    event.preventDefault()
    const form = event.target
    if (form === el.hallForm) {
      const text = el.hallInput.value.trim()
      if (!text) return
      if (sendWs({ type: 'hall:send', text })) el.hallInput.value = ''
      return
    }
    if (form === el.roomChatForm) {
      if (!state.room) return
      const text = el.roomInput.value.trim()
      if (!text) return
      if (sendWs({ type: 'room:chat', id: state.room.id, text })) el.roomInput.value = ''
      return
    }
    if (form === el.roomCreateForm) {
      const name = el.roomNameInput.value.trim()
      if (!name) return
      if (sendWs({ type: 'room:create', name })) el.roomNameInput.value = ''
      return
    }
    if (form === el.groupCreateForm) {
      const name = el.groupNameInput.value.trim()
      if (!name) return
      if (sendWs({ type: 'group:create', name })) el.groupNameInput.value = ''
      return
    }
    if (form === el.dmForm) {
      if (!state.activeThread) return
      const text = el.dmInput.value.trim()
      if (!text) return
      const sent = state.activeThread.type === 'dm'
        ? sendWs({ type: 'dm:send', to: state.activeThread.id, text })
        : sendWs({ type: 'group:send', id: state.activeThread.id, text })
      if (sent) el.dmInput.value = ''
      return
    }
    if (form === el.profileForm) {
      if (!state.user) return
      if (sendWs({ type: 'profile:set', tag: el.profileTag.value, color: el.profileColor.value })) {
        state.awaitingProfileSave = true
      }
    }
  }

  async function logout() {
    const token = state.token
    if (!token) return
    state.loggingOut = true
    setToken('')
    if (state.ws) {
      const ws = state.ws
      state.ws = null
      ws.onclose = null
      try { ws.close() } catch {}
    }
    clearSessionData()
    showLogin()
    try {
      await fetch('/api/logout', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
    } catch {}
    state.loggingOut = false
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('读取图片失败'))
      reader.readAsDataURL(file)
    })
  }

  async function uploadAvatar(payload) {
    if (!state.user) return
    el.avatarStatus.textContent = '上传中…'
    try {
      const result = await requestJson('/api/avatar', { method: 'POST', body: payload })
      state.user = { ...state.user, avatarV: Number(result.avatarV || 0) }
      renderHeader()
      if (state.activeTab === 'me') renderMeCard()
      el.avatarStatus.textContent = '头像已更新'
    } catch (error) {
      el.avatarStatus.textContent = ''
      toast(error.message || '头像更新失败', true)
    } finally {
      el.avatarFile.value = ''
    }
  }

  async function removeAvatar() {
    await uploadAvatar({ reset: true })
  }

  async function handleLogin(event) {
    event.preventDefault()
    const mode = event.submitter && event.submitter.dataset.mode === 'register' ? 'register' : 'login'
    const name = el.loginName.value.trim()
    const password = el.loginPass.value
    el.loginError.textContent = ''
    if (name.length < 2 || name.length > 16) {
      el.loginError.textContent = '昵称需要 2～16 个字符'
      return
    }
    if (password.length < 4 || password.length > 64) {
      el.loginError.textContent = '密码需要 4～64 位'
      return
    }
    const buttons = el.loginForm.querySelectorAll('button[type="submit"]')
    buttons.forEach((button) => { button.disabled = true })
    try {
      const data = await requestJson('/api/auth', {
        method: 'POST',
        body: { name, password, mode },
        token: null
      })
      setToken(data.token)
      clearSessionData()
      state.user = data.user
      state.activeTab = 'hall'
      showMain()
      renderHeader()
      activateTab('hall')
      connect()
    } catch (error) {
      el.loginError.textContent = error.message || '登录失败'
    } finally {
      buttons.forEach((button) => { button.disabled = false })
    }
  }

  function bindEvents() {
    el.loginForm.addEventListener('submit', handleLogin)
    el.mainView.addEventListener('click', handleMainClick)
    for (const form of [el.hallForm, el.roomChatForm, el.roomCreateForm, el.groupCreateForm, el.dmForm, el.profileForm]) {
      form.addEventListener('submit', handleSubmit)
    }
    el.avatarFile.addEventListener('change', async () => {
      const file = el.avatarFile.files && el.avatarFile.files[0]
      if (!file) return
      if (file.size > 4 * 1024 * 1024) {
        toast('图片太大，请选择较小的图片', true)
        el.avatarFile.value = ''
        return
      }
      try {
        const dataUrl = await readFileAsDataUrl(file)
        await uploadAvatar({ data: dataUrl })
      } catch (error) {
        toast(error.message || '上传失败', true)
        el.avatarFile.value = ''
      }
    })
    document.addEventListener('error', (event) => {
      const target = event.target
      if (target && target.tagName === 'IMG' && target.dataset.avatar) target.remove()
    }, true)
  }

  bindEvents()
  if (state.token) {
    el.loginError.textContent = '正在恢复登录…'
    connect()
  } else {
    showLogin()
  }
})()
