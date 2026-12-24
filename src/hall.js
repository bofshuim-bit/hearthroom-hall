import { hashToken, randomId } from './security.js'
import { getUserByToken, publicUser } from './auth.js'
import { cleanChatText, cleanColor, cleanLabel, cleanTag } from './validation.js'

const UNSUPPORTED_TYPES = new Set([
  'room:start',
  'room:advance',
  'room:restart',
  'room:board',
  'room:action',
  'room:grab',
  'wolf:send',
  'room:voice',
  'voice:speaking',
  'rtc:signal'
])

function compactRoomSummary(room) {
  const { players, ...summary } = room
  return summary
}

export class HallRuntime {
  constructor({ db, config, logger = console }) {
    this.db = db
    this.config = config
    this.logger = logger
    this.startedAt = Date.now()
    this.clients = new Set()
    this.online = new Map()
    this.stmts = new Map()
    this.shuttingDown = false
  }

  stmt(sql) {
    let statement = this.stmts.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.stmts.set(sql, statement)
    }
    return statement
  }

  userRow(id) {
    return this.stmt('SELECT * FROM users WHERE id = ?').get(String(id || '')) || null
  }

  roomRow(id) {
    return this.stmt('SELECT * FROM rooms WHERE id = ?').get(String(id || '')) || null
  }

  groupRow(id) {
    return this.stmt('SELECT * FROM chat_groups WHERE id = ?').get(String(id || '')) || null
  }

  roomPlayers(roomId) {
    return this.stmt(`
      SELECT u.id, u.name, u.color, u.tag, u.avatar_version, rm.joined_at
      FROM room_members rm
      JOIN users u ON u.id = rm.user_id
      WHERE rm.room_id = ?
      ORDER BY rm.joined_at ASC, u.id ASC
    `).all(roomId)
  }

  onlineUsers() {
    const users = []
    for (const conn of this.online.values()) {
      if (conn.user) users.push(publicUser(conn.user, { online: true }))
    }
    return users
  }

  compactOnlineUsers(current) {
    const limit = this.config.compactOnlineListLimit
    if (limit <= 0) return []
    const users = []
    if (current.user) users.push(publicUser(current.user, { online: true }))
    for (const conn of this.online.values()) {
      if (conn === current || !conn.user) continue
      if (users.length >= limit) break
      users.push(publicUser(conn.user, { online: true }))
    }
    return users
  }

  presenceMessage() {
    const onlineUsers = this.onlineUsers()
    return {
      type: 'presence',
      online: onlineUsers.map((user) => user.name),
      onlineUsers
    }
  }

  broadcastPresenceLegacy() {
    if (this.shuttingDown) return
    let data = null
    for (const conn of this.online.values()) {
      if (conn.compact) continue
      if (!data) data = JSON.stringify(this.presenceMessage())
      conn.sendRaw(data)
    }
  }

  notifyPresenceJoin(conn) {
    if (this.shuttingDown) return
    const delta = JSON.stringify({
      type: 'presence:delta',
      joined: conn.replacedExisting ? [] : [publicUser(conn.user, { online: true })],
      left: [],
      onlineCount: this.online.size
    })
    let legacyData = null
    for (const other of this.online.values()) {
      if (other === conn) continue
      if (other.compact) {
        if (!conn.replacedExisting) other.sendRaw(delta)
      } else {
        if (!legacyData) legacyData = JSON.stringify(this.presenceMessage())
        other.sendRaw(legacyData)
      }
    }
  }

  notifyPresenceLeave(conn) {
    if (this.shuttingDown) return
    const delta = JSON.stringify({
      type: 'presence:delta',
      joined: [],
      left: [conn.user.id],
      onlineCount: this.online.size
    })
    let legacyData = null
    for (const other of this.online.values()) {
      if (other.compact) {
        other.sendRaw(delta)
      } else {
        if (!legacyData) legacyData = JSON.stringify(this.presenceMessage())
        other.sendRaw(legacyData)
      }
    }
  }

  broadcast(message, except = null) {
    if (this.shuttingDown) return
    const data = JSON.stringify(message)
    for (const conn of this.online.values()) {
      if (conn === except) continue
      try {
        conn.sendRaw(data)
      } catch {
        // A closing socket must not break the broadcasts for everyone else.
      }
    }
  }

  sendToUser(userId, message) {
    const conn = this.online.get(userId)
    if (conn) conn.send(message)
  }

  refreshUser(userId) {
    const row = this.userRow(userId)
    if (!row) return null
    const conn = this.online.get(userId)
    if (conn) conn.user = row
    return row
  }

  notifyProfileChanged(userId) {
    const row = this.refreshUser(userId)
    if (!row) return
    this.broadcast({ type: 'profile:updated', user: publicUser(row) })
    this.broadcastPresenceLegacy()
  }

  authenticate(conn, token) {
    if (!token) return null
    const user = getUserByToken(this.db, token)
    if (!user) return null

    const previous = this.online.get(user.id)
    conn.replacedExisting = Boolean(previous && previous !== conn)
    if (previous && previous !== conn) {
      previous.replaced = true
      this.leaveRoom(previous, { notify: false })
      try {
        previous.ws.close(4002, 'replaced')
      } catch {
        // The old socket may already be closed.
      }
    }

    conn.authenticated = true
    conn.user = user
    conn.sessionHash = hashToken(token)
    this.online.set(user.id, conn)
    const membership = this.stmt('SELECT room_id FROM room_members WHERE user_id = ?').get(user.id)
    conn.roomId = membership ? membership.room_id : null
    return user
  }

  authOk(conn) {
    const compact = conn.compact === true
    const currentRoom = conn.roomId ? this.roomRow(conn.roomId) : null
    const base = {
      type: 'auth:ok',
      user: publicUser(conn.user),
      hallMsgs: this.hallMessages(this.config.hallHistoryLimit),
      onlineCount: this.online.size,
      social: this.socialSnapshot(conn.user.id),
      room: currentRoom ? this.roomState(currentRoom, conn.user.id) : null
    }
    if (compact) {
      const onlineUsers = this.compactOnlineUsers(conn)
      return {
        ...base,
        compact: true,
        onlineUsers,
        onlineTruncated: onlineUsers.length < this.online.size,
        onlineListLimit: this.config.compactOnlineListLimit,
        rooms: this.roomSummaries().map(compactRoomSummary)
      }
    }
    const onlineUsers = this.onlineUsers()
    return {
      ...base,
      online: onlineUsers.map((user) => user.name),
      onlineUsers,
      rooms: this.roomSummaries()
    }
  }

  onConnectionClosed(conn) {
    this.clients.delete(conn)
    if (conn.replaced || !conn.authenticated || !conn.user) return
    if (this.online.get(conn.user.id) !== conn) return
    this.online.delete(conn.user.id)
    this.leaveRoom(conn, { notify: false })
    this.notifyPresenceLeave(conn)
  }

  closeSession(sessionHash, code = 4001) {
    for (const conn of this.online.values()) {
      if (conn.sessionHash === sessionHash) {
        try {
          conn.ws.close(code, 'session_revoked')
        } catch {
          // Ignore an already-closed socket.
        }
      }
    }
  }

  shutdown() {
    this.shuttingDown = true
    for (const conn of this.clients) {
      try {
        conn.ws.terminate()
      } catch {
        // Ignore.
      }
    }
  }

  // ---------- messages ----------

  hallMessages(limit) {
    if (limit <= 0) return []
    return this.stmt(`
      SELECT id, from_id, name, text, ts FROM hall_messages
      ORDER BY id DESC LIMIT ?
    `).all(limit).reverse().map((row) => ({
      id: Number(row.id),
      seq: Number(row.id),
      from: row.from_id,
      name: row.name,
      text: row.text,
      ts: row.ts
    }))
  }

  roomMessages(roomId, limit) {
    if (limit <= 0) return []
    return this.stmt(`
      SELECT id, from_id, name, text, ts FROM room_messages
      WHERE room_id = ? ORDER BY id DESC LIMIT ?
    `).all(roomId, limit).reverse().map((row) => ({
      id: Number(row.id),
      from: row.from_id,
      name: row.name,
      text: row.text,
      ts: row.ts
    }))
  }

  dmMessages(userId, otherId, limit) {
    if (limit <= 0) return []
    return this.stmt(`
      SELECT id, from_id, to_id, name, text, ts FROM dm_messages
      WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)
      ORDER BY id DESC LIMIT ?
    `).all(userId, otherId, otherId, userId, limit).reverse().map((row) => ({
      id: Number(row.id),
      from: row.from_id,
      to: row.to_id,
      name: row.name,
      text: row.text,
      ts: row.ts
    }))
  }

  groupMessages(groupId, limit) {
    if (limit <= 0) return []
    return this.stmt(`
      SELECT id, from_id, name, text, ts FROM group_messages
      WHERE group_id = ? ORDER BY id DESC LIMIT ?
    `).all(groupId, limit).reverse().map((row) => ({
      id: Number(row.id),
      from: row.from_id,
      name: row.name,
      text: row.text,
      ts: row.ts
    }))
  }

  // ---------- rooms ----------

  roomMemberIds(roomId) {
    return this.stmt('SELECT user_id FROM room_members WHERE room_id = ? ORDER BY joined_at ASC, user_id ASC')
      .all(roomId).map((row) => row.user_id)
  }

  roomPlayer(roomId, userId) {
    return this.roomPlayers(roomId).find((player) => player.id === userId) || null
  }

  toRoomPlayer(player, ownerId, viewerId) {
    return {
      id: player.id,
      name: player.name,
      color: player.color,
      tag: player.tag || '',
      avatarV: Number(player.avatar_version || 0),
      alive: true,
      role: null,
      roleLabel: '',
      isOwner: player.id === ownerId,
      isSelf: player.id === viewerId
    }
  }

  roomSummary(room) {
    const players = this.roomPlayers(room.id).map((player) => this.toRoomPlayer(player, room.owner_id, ''))
    const owner = this.userRow(room.owner_id)
    return {
      id: room.id,
      name: room.name,
      ownerId: room.owner_id,
      ownerName: owner?.name || '',
      maxPlayers: room.max_players,
      players,
      playerCount: players.length,
      phase: 'lobby',
      phaseLabel: '等待中',
      boardId: 'generic',
      boardName: 'Hearthroom Hall',
      round: 0,
      createdAt: room.created_at
    }
  }

  roomSummaries() {
    return this.stmt('SELECT * FROM rooms ORDER BY created_at DESC, id ASC').all()
      .map((room) => this.roomSummary(room))
  }

  roomState(room, viewerId) {
    const players = this.roomPlayers(room.id)
    const owner = this.userRow(room.owner_id)
    const roomPlayers = players.map((player) => this.toRoomPlayer(player, room.owner_id, viewerId))
    const you = roomPlayers.find((player) => player.id === viewerId) || null
    return {
      id: room.id,
      name: room.name,
      ownerId: room.owner_id,
      ownerName: owner?.name || '',
      maxPlayers: room.max_players,
      phase: 'lobby',
      phaseLabel: '等待中',
      boardId: 'generic',
      boardName: 'Hearthroom Hall',
      round: 0,
      players: roomPlayers,
      you,
      chats: this.roomMessages(room.id, this.config.roomHistoryLimit),
      createdAt: room.created_at
    }
  }

  sendRoomState(roomId) {
    const room = this.roomRow(roomId)
    if (!room) return
    for (const userId of this.roomMemberIds(roomId)) {
      const conn = this.online.get(userId)
      if (conn) conn.send({ type: 'room:state', room: this.roomState(room, userId) })
    }
  }

  broadcastRoomList() {
    if (this.shuttingDown) return
    const rooms = this.roomSummaries()
    let legacyData = null
    let compactData = null
    for (const conn of this.online.values()) {
      if (conn.compact) {
        if (!compactData) {
          compactData = JSON.stringify({ type: 'room:list', rooms: rooms.map(compactRoomSummary) })
        }
        conn.sendRaw(compactData)
      } else {
        if (!legacyData) legacyData = JSON.stringify({ type: 'room:list', rooms })
        conn.sendRaw(legacyData)
      }
    }
  }

  leaveRoom(conn, { notify }) {
    const roomId = conn.roomId
    if (!roomId) return
    conn.roomId = null
    const room = this.roomRow(roomId)
    if (!room) return

    this.stmt('DELETE FROM room_members WHERE room_id = ? AND user_id = ?').run(roomId, conn.user.id)
    if (notify && conn.ws.readyState === 1 && !conn.replaced) {
      conn.send({ type: 'room:left', roomId })
    }

    const remaining = this.roomMemberIds(roomId)
    if (remaining.length === 0) {
      this.stmt('DELETE FROM rooms WHERE id = ?').run(roomId)
    } else {
      if (room.owner_id === conn.user.id) {
        this.stmt('UPDATE rooms SET owner_id = ? WHERE id = ?').run(remaining[0], roomId)
      }
      this.sendRoomState(roomId)
    }
    this.broadcastRoomList()
  }

  // ---------- profiles and social ----------

  profileFor(userId, viewerId) {
    const row = this.userRow(userId)
    if (!row) return null
    return {
      ...publicUser(row),
      isSelf: userId === viewerId,
      online: this.online.has(userId),
      stats: { games: 0, wins: 0, boards: {}, roles: {} }
    }
  }

  socialSnapshot(userId) {
    const friends = this.stmt(`
      SELECT u.* FROM friendships f
      JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
      WHERE f.status = 'accepted' AND (f.requester_id = ? OR f.addressee_id = ?)
      ORDER BY u.name COLLATE NOCASE
    `).all(userId, userId, userId).map((row) => publicUser(row, { online: this.online.has(row.id) }))

    const incoming = this.stmt(`
      SELECT u.* FROM friendships f
      JOIN users u ON u.id = f.requester_id
      WHERE f.addressee_id = ? AND f.status = 'pending'
      ORDER BY u.name COLLATE NOCASE
    `).all(userId).map((row) => publicUser(row, { online: this.online.has(row.id) }))

    const outgoing = this.stmt(`
      SELECT u.* FROM friendships f
      JOIN users u ON u.id = f.addressee_id
      WHERE f.requester_id = ? AND f.status = 'pending'
      ORDER BY u.name COLLATE NOCASE
    `).all(userId).map((row) => publicUser(row, { online: this.online.has(row.id) }))

    const groups = this.stmt(`
      SELECT g.* FROM chat_groups g
      JOIN group_members gm ON gm.group_id = g.id
      WHERE gm.user_id = ?
      ORDER BY g.created_at ASC
    `).all(userId).map((group) => {
      const owner = this.userRow(group.owner_id)
      const members = this.stmt(`
        SELECT u.* FROM group_members gm
        JOIN users u ON u.id = gm.user_id
        WHERE gm.group_id = ?
        ORDER BY gm.joined_at ASC, u.name COLLATE NOCASE
      `).all(group.id).map((row) => publicUser(row, { online: this.online.has(row.id) }))
      return {
        id: group.id,
        name: group.name,
        ownerId: group.owner_id,
        ownerName: owner?.name || '',
        members,
        messages: this.groupMessages(group.id, this.config.groupHistoryLimit)
      }
    })

    return { friends, incoming, outgoing, groups }
  }

  sendSocial(userId) {
    this.sendToUser(userId, { type: 'social:snapshot', social: this.socialSnapshot(userId) })
  }

  areFriends(a, b) {
    const row = this.stmt(`
      SELECT 1 AS yes FROM friendships
      WHERE status = 'accepted'
        AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))
      LIMIT 1
    `).get(a, b, b, a)
    return Boolean(row)
  }

  isGroupMember(groupId, userId) {
    return Boolean(this.stmt('SELECT 1 AS yes FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId))
  }
}

export class HallConnection {
  constructor(runtime, ws) {
    this.runtime = runtime
    this.ws = ws
    this.authenticated = false
    this.user = null
    this.sessionHash = null
    this.roomId = null
    this.replaced = false
    this.replacedExisting = false
    this.compact = false
    this.closed = false
    this.heartbeat = null

    ws.isAlive = true
    ws.on('pong', () => { ws.isAlive = true })
    ws.on('message', (data) => this.onMessage(data))
    ws.on('close', () => this.onClose())
    ws.on('error', () => {})

    this.heartbeat = setInterval(() => {
      if (ws.isAlive === false) {
        ws.terminate()
        return
      }
      ws.isAlive = false
      try {
        ws.ping()
      } catch {
        // Ignore.
      }
    }, runtime.config.heartbeatMs)
    this.heartbeat.unref?.()
    runtime.clients.add(this)
  }

  send(message) {
    if (this.ws.readyState !== 1) return
    try {
      this.ws.send(JSON.stringify(message))
    } catch {
      // A client that disappears mid-write is handled by the close event.
    }
  }

  sendRaw(data) {
    if (this.ws.readyState === 1) this.ws.send(data)
  }

  sendError(message, code = '') {
    this.send({ type: 'error', message, ...(code ? { code } : {}) })
  }

  onMessage(data) {
    let message
    try {
      message = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data))
    } catch {
      this.sendError('消息格式不正确', 'bad_json')
      return
    }
    if (!message || typeof message !== 'object' || Array.isArray(message) || typeof message.type !== 'string') {
      this.sendError('消息格式不正确', 'bad_message')
      return
    }

    if (message.type === 'ping') {
      this.send({ type: 'pong', t: message.t })
      return
    }
    if (message.type === 'auth') {
      this.handleAuth(message)
      return
    }
    if (!this.authenticated || !this.user) {
      this.sendError('请先登录', 'auth_required')
      return
    }
    if (this.runtime.online.get(this.user.id) !== this) {
      // Another connection has replaced this session.
      return
    }
    try {
      this.dispatch(message)
    } catch (error) {
      this.runtime.logger.error?.('[hall] message failed:', error)
      this.sendError('服务器内部错误')
    }
  }

  handleAuth(message) {
    if (this.authenticated) return
    this.compact = message.compact === true
    const token = typeof message.token === 'string' ? message.token : ''
    const user = this.runtime.authenticate(this, token)
    if (!user) {
      this.sendError('登录已失效，请重新登录', 'auth_failed')
      this.ws.close(4001, 'auth_failed')
      return
    }
    this.send(this.runtime.authOk(this))
    this.runtime.notifyPresenceJoin(this)
  }

  onClose() {
    if (this.closed) return
    this.closed = true
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    this.runtime.onConnectionClosed(this)
  }

  get db() {
    return this.runtime.db
  }

  get config() {
    return this.runtime.config
  }

  dispatch(message) {
    const me = this.user
    switch (message.type) {
      case 'profile:get': {
        const uid = String(message.uid || '')
        this.send({ type: 'profile:data', uid, profile: this.runtime.profileFor(uid, me.id) })
        return
      }
      case 'profile:set': {
        const tag = cleanTag(message.tag)
        if (tag.error) return this.sendError(tag.error)
        const color = cleanColor(message.color)
        if (color.error) return this.sendError(color.error)
        this.runtime.stmt('UPDATE users SET tag = ?, color = ?, updated_at = ? WHERE id = ?')
          .run(tag.value, color.value, Date.now(), me.id)
        this.runtime.notifyProfileChanged(me.id)
        return
      }
      case 'social:get':
        this.runtime.sendSocial(me.id)
        return
      case 'friend:request':
        return this.friendRequest(message)
      case 'friend:accept':
        return this.friendAccept(message)
      case 'friend:decline':
        return this.friendDecline(message)
      case 'friend:remove':
        return this.friendRemove(message)
      case 'group:create':
        return this.groupCreate(message)
      case 'group:invite':
        return this.groupInvite(message)
      case 'group:rename':
        return this.groupRename(message)
      case 'group:leave':
        return this.groupLeave(message)
      case 'group:disband':
        return this.groupDisband(message)
      case 'group:send':
        return this.groupSend(message)
      case 'dm:open':
        return this.dmOpen(message)
      case 'dm:send':
        return this.dmSend(message)
      case 'hall:send':
        return this.hallSend(message)
      case 'room:list': {
        const rooms = this.runtime.roomSummaries()
        this.send({ type: 'room:list', rooms: this.compact ? rooms.map(compactRoomSummary) : rooms })
        return
      }
      case 'room:create':
        return this.roomCreate(message)
      case 'room:join':
        return this.roomJoin(message)
      case 'room:leave':
        if (!this.roomId) return this.sendError('你不在房间里')
        this.runtime.leaveRoom(this, { notify: true })
        return
      case 'room:chat':
        return this.roomChat(message)
      default:
        if (UNSUPPORTED_TYPES.has(message.type)) {
          this.sendError('这是 Hearthroom Hall 卡片房间服务端，未启用狼人杀、语音或其他游戏玩法。', 'unsupported')
        } else {
          this.sendError('未知消息类型', 'unknown')
        }
    }
  }

  friendRequest(message) {
    const me = this.user
    const to = String(message.to || '')
    const target = this.runtime.userRow(to)
    if (!target) return this.sendError('找不到这个玩家')
    if (target.id === me.id) return this.sendError('不能添加自己为好友')
    const existing = this.runtime.stmt(`
      SELECT * FROM friendships
      WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
    `).get(me.id, to, to, me.id)
    if (existing && existing.status === 'accepted') return this.sendError('你们已经是好友了')
    if (existing && existing.status === 'pending') {
      if (existing.requester_id === target.id) {
        this.runtime.stmt("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE requester_id = ? AND addressee_id = ?")
          .run(Date.now(), target.id, me.id)
        this.runtime.sendSocial(me.id)
        this.runtime.sendSocial(target.id)
      } else {
        this.sendError('已经发送过好友申请')
      }
      return
    }
    const now = Date.now()
    this.runtime.stmt("INSERT INTO friendships (requester_id, addressee_id, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)")
      .run(me.id, to, now, now)
    this.runtime.sendSocial(me.id)
    this.runtime.sendSocial(to)
  }

  friendAccept(message) {
    const me = this.user
    const from = String(message.from || '')
    const request = this.runtime.stmt(`
      SELECT * FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'
    `).get(from, me.id)
    if (!request) return this.sendError('没有找到这条好友申请')
    this.runtime.stmt("UPDATE friendships SET status = 'accepted', updated_at = ? WHERE requester_id = ? AND addressee_id = ?")
      .run(Date.now(), from, me.id)
    this.runtime.sendSocial(me.id)
    this.runtime.sendSocial(from)
  }

  friendDecline(message) {
    const me = this.user
    const from = String(message.from || '')
    this.runtime.stmt("DELETE FROM friendships WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'")
      .run(from, me.id)
    this.runtime.sendSocial(me.id)
    this.runtime.sendSocial(from)
  }

  friendRemove(message) {
    const me = this.user
    const other = String(message.id || '')
    if (!other) return this.sendError('缺少玩家 ID')
    this.runtime.stmt(`
      DELETE FROM friendships
      WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
    `).run(me.id, other, other, me.id)
    this.runtime.sendSocial(me.id)
    this.runtime.sendSocial(other)
  }

  groupCreate(message) {
    const me = this.user
    const name = cleanLabel(message.name, this.config.groupNameMax, '群名称')
    if (name.error) return this.sendError(name.error)
    const id = randomId(6)
    const now = Date.now()
    this.runtime.db.exec('BEGIN IMMEDIATE')
    try {
      this.runtime.stmt('INSERT INTO chat_groups (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)')
        .run(id, name.value, me.id, now)
      this.runtime.stmt('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)')
        .run(id, me.id, now)
      this.runtime.db.exec('COMMIT')
    } catch (error) {
      this.runtime.db.exec('ROLLBACK')
      throw error
    }
    this.runtime.sendSocial(me.id)
  }

  groupInvite(message) {
    const me = this.user
    const groupId = String(message.id || '')
    const targetId = String(message.uid || '')
    const group = this.runtime.groupRow(groupId)
    if (!group) return this.sendError('群聊不存在')
    if (group.owner_id !== me.id) return this.sendError('只有群主可以邀请成员')
    const target = this.runtime.userRow(targetId)
    if (!target) return this.sendError('找不到这个玩家')
    if (!this.runtime.areFriends(me.id, targetId)) return this.sendError('只能邀请好友进群')
    if (this.runtime.isGroupMember(groupId, targetId)) return this.sendError('对方已经在群里')
    this.runtime.stmt('INSERT INTO group_members (group_id, user_id, joined_at) VALUES (?, ?, ?)')
      .run(groupId, targetId, Date.now())
    for (const member of this.runtime.stmt('SELECT user_id FROM group_members WHERE group_id = ?').all(groupId)) {
      this.runtime.sendSocial(member.user_id)
    }
  }

  groupRename(message) {
    const me = this.user
    const groupId = String(message.id || '')
    const group = this.runtime.groupRow(groupId)
    if (!group) return this.sendError('群聊不存在')
    if (group.owner_id !== me.id) return this.sendError('只有群主可以修改群名')
    const name = cleanLabel(message.name, this.config.groupNameMax, '群名称')
    if (name.error) return this.sendError(name.error)
    this.runtime.stmt('UPDATE chat_groups SET name = ? WHERE id = ?').run(name.value, groupId)
    for (const member of this.runtime.stmt('SELECT user_id FROM group_members WHERE group_id = ?').all(groupId)) {
      this.runtime.sendSocial(member.user_id)
    }
  }

  groupLeave(message) {
    const me = this.user
    const groupId = String(message.id || '')
    const group = this.runtime.groupRow(groupId)
    if (!group) return this.sendError('群聊不存在')
    if (!this.runtime.isGroupMember(groupId, me.id)) return this.sendError('你不在这个群里')
    if (group.owner_id === me.id) return this.sendError('群主请使用解散群聊')
    this.runtime.stmt('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(groupId, me.id)
    this.runtime.sendSocial(me.id)
    for (const member of this.runtime.stmt('SELECT user_id FROM group_members WHERE group_id = ?').all(groupId)) {
      this.runtime.sendSocial(member.user_id)
    }
  }

  groupDisband(message) {
    const me = this.user
    const groupId = String(message.id || '')
    const group = this.runtime.groupRow(groupId)
    if (!group) return this.sendError('群聊不存在')
    if (group.owner_id !== me.id) return this.sendError('只有群主可以解散群聊')
    const members = this.runtime.stmt('SELECT user_id FROM group_members WHERE group_id = ?').all(groupId)
    this.runtime.stmt('DELETE FROM chat_groups WHERE id = ?').run(groupId)
    for (const member of members) {
      this.runtime.sendToUser(member.user_id, { type: 'group:removed', id: groupId })
      this.runtime.sendSocial(member.user_id)
    }
  }

  groupSend(message) {
    const me = this.user
    const groupId = String(message.id || '')
    if (!this.runtime.isGroupMember(groupId, me.id)) return this.sendError('你不在这个群里')
    const text = cleanChatText(message.text, this.config.messageMaxLen)
    if (text.error) return this.sendError(text.error)
    const now = Date.now()
    const result = this.runtime.stmt('INSERT INTO group_messages (group_id, from_id, name, text, ts) VALUES (?, ?, ?, ?, ?)')
      .run(groupId, me.id, me.name, text.value, now)
    const chatMessage = {
      id: Number(result.lastInsertRowid),
      from: me.id,
      name: me.name,
      text: text.value,
      ts: now
    }
    const event = { type: 'group:msg', id: groupId, message: chatMessage }
    for (const member of this.runtime.stmt('SELECT user_id FROM group_members WHERE group_id = ?').all(groupId)) {
      this.runtime.sendToUser(member.user_id, event)
    }
  }

  dmOpen(message) {
    const me = this.user
    const other = String(message.with || '')
    if (!this.runtime.userRow(other)) return this.sendError('找不到这个玩家')
    if (!this.runtime.areFriends(me.id, other)) return this.sendError('只能和好友私聊')
    this.send({
      type: 'dm:history',
      with: other,
      messages: this.runtime.dmMessages(me.id, other, this.config.dmHistoryLimit)
    })
  }

  dmSend(message) {
    const me = this.user
    const to = String(message.to || '')
    const target = this.runtime.userRow(to)
    if (!target) return this.sendError('找不到这个玩家')
    if (to === me.id) return this.sendError('不能给自己发私聊')
    if (!this.runtime.areFriends(me.id, to)) return this.sendError('只能和好友私聊')
    const text = cleanChatText(message.text, this.config.messageMaxLen)
    if (text.error) return this.sendError(text.error)
    const now = Date.now()
    const result = this.runtime.stmt('INSERT INTO dm_messages (from_id, to_id, name, text, ts) VALUES (?, ?, ?, ?, ?)')
      .run(me.id, to, me.name, text.value, now)
    const chatMessage = {
      id: Number(result.lastInsertRowid),
      from: me.id,
      to,
      name: me.name,
      text: text.value,
      ts: now
    }
    const event = { type: 'dm:msg', message: chatMessage }
    this.runtime.sendToUser(me.id, event)
    this.runtime.sendToUser(to, event)
  }

  hallSend(message) {
    const me = this.user
    const text = cleanChatText(message.text, this.config.messageMaxLen)
    if (text.error) return this.sendError(text.error)
    const now = Date.now()
    const result = this.runtime.stmt('INSERT INTO hall_messages (from_id, name, text, ts) VALUES (?, ?, ?, ?)')
      .run(me.id, me.name, text.value, now)
    const chatMessage = {
      id: Number(result.lastInsertRowid),
      seq: Number(result.lastInsertRowid),
      from: me.id,
      name: me.name,
      text: text.value,
      ts: now
    }
    this.runtime.broadcast({ type: 'hall:msg', message: chatMessage })
  }

  roomCreate(message) {
    const me = this.user
    const membership = this.runtime.stmt('SELECT room_id FROM room_members WHERE user_id = ?').get(me.id)
    if (membership) return this.sendError('你已经在房间里了')
    const name = cleanLabel(message.name, this.config.roomNameMax, '房间名称')
    if (name.error) return this.sendError(name.error)
    const count = Number(this.runtime.stmt('SELECT COUNT(*) AS count FROM rooms').get().count)
    if (count >= this.config.maxRooms) return this.sendError('房间数量已达上限')
    const id = randomId(6)
    const now = Date.now()
    this.runtime.db.exec('BEGIN IMMEDIATE')
    try {
      this.runtime.stmt('INSERT INTO rooms (id, name, owner_id, max_players, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, name.value, me.id, this.config.maxRoomPlayers, now)
      this.runtime.stmt('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)')
        .run(id, me.id, now)
      this.runtime.db.exec('COMMIT')
    } catch (error) {
      this.runtime.db.exec('ROLLBACK')
      throw error
    }
    this.roomId = id
    this.runtime.sendRoomState(id)
    this.runtime.broadcastRoomList()
  }

  roomJoin(message) {
    const me = this.user
    const roomId = String(message.id || '')
    const room = this.runtime.roomRow(roomId)
    if (!room) return this.sendError('房间不存在')
    const current = this.runtime.stmt('SELECT room_id FROM room_members WHERE user_id = ?').get(me.id)
    if (current) {
      if (current.room_id === roomId) {
        this.send({ type: 'room:state', room: this.runtime.roomState(room, me.id) })
      } else {
        this.sendError('你已经在一个房间里了')
      }
      return
    }
    const count = Number(this.runtime.stmt('SELECT COUNT(*) AS count FROM room_members WHERE room_id = ?').get(roomId).count)
    if (count >= room.max_players) return this.sendError('房间已满')
    this.runtime.stmt('INSERT INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)')
      .run(roomId, me.id, Date.now())
    this.roomId = roomId
    this.runtime.sendRoomState(roomId)
    this.runtime.broadcastRoomList()
  }

  roomChat(message) {
    const me = this.user
    const roomId = String(message.id || '')
    if (!this.roomId || this.roomId !== roomId) return this.sendError('你不在这个房间里')
    const text = cleanChatText(message.text, this.config.messageMaxLen)
    if (text.error) return this.sendError(text.error)
    const now = Date.now()
    const result = this.runtime.stmt('INSERT INTO room_messages (room_id, from_id, name, text, ts) VALUES (?, ?, ?, ?, ?)')
      .run(roomId, me.id, me.name, text.value, now)
    const chatMessage = {
      id: Number(result.lastInsertRowid),
      from: me.id,
      name: me.name,
      text: text.value,
      ts: now
    }
    const event = { type: 'room:chat', roomId, message: chatMessage }
    for (const userId of this.runtime.roomMemberIds(roomId)) {
      this.runtime.sendToUser(userId, event)
    }
  }
}
