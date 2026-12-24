import test from 'node:test'
import assert from 'node:assert/strict'
import WebSocket from 'ws'
import { loadConfig } from '../src/config.js'
import { createHallServer } from '../src/server.js'

const silentLogger = { error() {}, warn() {}, log() {} }

class TestClient {
  constructor(ws) {
    this.ws = ws
    this.queue = []
    this.waiters = []
    this.closed = null
    ws.on('message', (data) => {
      let message
      try { message = JSON.parse(data.toString()) } catch { return }
      for (let i = 0; i < this.waiters.length; i += 1) {
        const waiter = this.waiters[i]
        if (waiter.type !== message.type) continue
        let matches = false
        try { matches = waiter.predicate(message) } catch { matches = false }
        if (!matches) continue
        this.waiters.splice(i, 1)
        clearTimeout(waiter.timer)
        waiter.resolve(message)
        return
      }
      this.queue.push(message)
    })
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() }
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(`websocket closed (${code}): waiting for ${waiter.type}`))
      }
    })
    this.opened = new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
  }

  static async connect(url) {
    const client = new TestClient(new WebSocket(url))
    await client.opened
    return client
  }

  send(message) {
    this.ws.send(JSON.stringify(message))
  }

  waitFor(type, predicate = () => true, timeoutMs = 3000) {
    const index = this.queue.findIndex((message) => message.type === type && predicate(message))
    if (index >= 0) return Promise.resolve(this.queue.splice(index, 1)[0])
    return new Promise((resolve, reject) => {
      const waiter = { type, predicate, resolve, reject, timer: null }
      waiter.timer = setTimeout(() => {
        const i = this.waiters.indexOf(waiter)
        if (i >= 0) this.waiters.splice(i, 1)
        reject(new Error(`timeout waiting for ${type}`))
      }, timeoutMs)
      waiter.timer.unref?.()
      this.waiters.push(waiter)
    })
  }

  waitClose(timeoutMs = 3000) {
    if (this.closed) return Promise.resolve(this.closed)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for close')), timeoutMs)
      timer.unref?.()
      this.ws.once('close', (code, reason) => {
        clearTimeout(timer)
        resolve({ code, reason: reason.toString() })
      })
    })
  }

  close() {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close()
    }
  }
}

async function startServer(t, overrides = {}) {
  const config = loadConfig({}, {
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    heartbeatMs: 60_000,
    ...overrides
  })
  const server = createHallServer({ config, logger: silentLogger })
  const address = await server.listen()
  t.after(async () => {
    for (const client of server.wss.clients) {
      try { client.terminate() } catch {}
    }
    await server.close()
  })
  const base = `http://127.0.0.1:${address.port}`
  return { server, base, wsUrl: `ws://127.0.0.1:${address.port}/ws` }
}

async function request(base, method, path, { body, token } = {}) {
  const headers = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (token) headers.authorization = `Bearer ${token}`
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch {}
  return { status: response.status, data, headers: response.headers, text }
}

async function register(base, name) {
  const result = await request(base, 'POST', '/api/auth', {
    body: { name, password: '1234', mode: 'register' }
  })
  assert.equal(result.status, 200, JSON.stringify(result.data))
  return result.data
}

async function connectClient(wsUrl, token, extra = {}) {
  const client = await TestClient.connect(wsUrl)
  client.send({ type: 'auth', token, ...extra })
  const auth = await client.waitFor('auth:ok')
  return { client, auth }
}

test('HTTP auth: register, login, wrong password and duplicate names', async (t) => {
  const { base } = await startServer(t)
  const first = await register(base, 'alice')
  assert.equal(first.ok, true)
  assert.ok(first.token.length > 20)
  assert.equal(first.user.name, 'alice')

  const duplicate = await request(base, 'POST', '/api/auth', {
    body: { name: 'alice', password: '1234', mode: 'register' }
  })
  assert.equal(duplicate.status, 409)

  const wrong = await request(base, 'POST', '/api/auth', {
    body: { name: 'alice', password: 'wrong', mode: 'login' }
  })
  assert.equal(wrong.status, 401)

  const ok = await request(base, 'POST', '/api/auth', {
    body: { name: 'alice', password: '1234', mode: 'login' }
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.data.user.id, first.user.id)

  const missing = await request(base, 'POST', '/api/auth', {
    body: { name: 'missing', password: '1234', mode: 'login' }
  })
  assert.equal(missing.status, 404)

  const invalid = await request(base, 'POST', '/api/auth', {
    body: { name: 'x', password: '1234', mode: 'register' }
  })
  assert.equal(invalid.status, 400)
})

test('WebSocket hall, presence, rooms, room chat and reconnect history', async (t) => {
  const { base, wsUrl } = await startServer(t)
  const alice = await register(base, 'alice')
  const bob = await register(base, 'bob')

  const A = await connectClient(wsUrl, alice.token)
  assert.equal(A.auth.user.id, alice.user.id)
  assert.deepEqual(A.auth.onlineUsers.map((user) => user.id), [alice.user.id])
  assert.ok(Array.isArray(A.auth.rooms))
  assert.ok(Array.isArray(A.auth.hallMsgs))

  const B = await connectClient(wsUrl, bob.token)
  assert.equal(B.auth.onlineUsers.length, 2)
  const seenBob = await A.client.waitFor('presence', (m) => m.onlineUsers.some((user) => user.id === bob.user.id))
  assert.equal(seenBob.onlineUsers.length, 2)

  A.client.send({ type: 'hall:send', text: '大家好' })
  const hallA = await A.client.waitFor('hall:msg', (m) => m.message.text === '大家好')
  const hallB = await B.client.waitFor('hall:msg', (m) => m.message.text === '大家好')
  assert.equal(hallA.message.from, alice.user.id)
  assert.equal(hallA.message.name, 'alice')
  assert.equal(hallB.message.text, '大家好')

  A.client.send({ type: 'room:create', name: '测试房' })
  const roomStateA = await A.client.waitFor('room:state', (m) => m.room?.name === '测试房')
  const roomId = roomStateA.room.id
  assert.equal(roomStateA.room.ownerId, alice.user.id)
  assert.equal(roomStateA.room.phase, 'lobby')
  assert.equal(roomStateA.room.players.length, 1)
  assert.equal(roomStateA.room.you.id, alice.user.id)
  assert.equal(roomStateA.room.chats.length, 0)
  await B.client.waitFor('room:list', (m) => m.rooms.some((room) => room.id === roomId && room.playerCount === 1))

  B.client.send({ type: 'room:join', id: roomId })
  const joinedStateB = await B.client.waitFor('room:state', (m) => m.room?.id === roomId && m.room.players.length === 2)
  assert.equal(joinedStateB.room.you.id, bob.user.id)
  const joinedStateA = await A.client.waitFor('room:state', (m) => m.room?.id === roomId && m.room.players.length === 2)
  assert.equal(joinedStateA.room.players.find((player) => player.id === bob.user.id).name, 'bob')

  B.client.send({ type: 'room:chat', id: roomId, text: '房间里好' })
  const roomChatA = await A.client.waitFor('room:chat', (m) => m.roomId === roomId && m.message.text === '房间里好')
  const roomChatB = await B.client.waitFor('room:chat', (m) => m.roomId === roomId && m.message.text === '房间里好')
  assert.equal(roomChatA.message.from, bob.user.id)
  assert.equal(roomChatB.message.name, 'bob')

  B.client.send({ type: 'room:leave', id: roomId })
  await B.client.waitFor('room:left', (m) => m.roomId === roomId)
  const afterLeave = await A.client.waitFor('room:state', (m) => m.room?.id === roomId && m.room.players.length === 1)
  assert.equal(afterLeave.room.players[0].id, alice.user.id)

  B.client.close()
  const seenBobGone = await A.client.waitFor('presence', (m) => m.onlineUsers.length === 1)
  assert.equal(seenBobGone.onlineUsers[0].id, alice.user.id)

  const B2 = await connectClient(wsUrl, bob.token)
  assert.equal(B2.auth.room, null)
  assert.equal(B2.auth.hallMsgs.length, 1)
  assert.equal(B2.auth.hallMsgs[0].text, '大家好')
  assert.equal(B2.auth.onlineUsers.length, 2)

  B2.client.send({ type: 'room:start', id: roomId })
  const unsupported = await B2.client.waitFor('error')
  assert.equal(unsupported.code, 'unsupported')
})

test('profiles, friends, DMs and group chat', async (t) => {
  const { base, wsUrl } = await startServer(t)
  const alice = await register(base, 'alice')
  const bob = await register(base, 'bob')
  const A = await connectClient(wsUrl, alice.token)
  const B = await connectClient(wsUrl, bob.token)
  await A.client.waitFor('presence', (m) => m.onlineUsers.length === 2)

  A.client.send({ type: 'profile:get', uid: alice.user.id })
  const profile = await A.client.waitFor('profile:data')
  assert.equal(profile.profile.id, alice.user.id)
  assert.equal(profile.profile.isSelf, true)
  assert.deepEqual(profile.profile.stats, { games: 0, wins: 0, boards: {}, roles: {} })

  A.client.send({ type: 'profile:set', tag: '大厅测试', color: '#7fb1d9' })
  const updatedA = await A.client.waitFor('profile:updated', (m) => m.user.id === alice.user.id)
  const updatedB = await B.client.waitFor('profile:updated', (m) => m.user.id === alice.user.id)
  assert.equal(updatedA.user.tag, '大厅测试')
  assert.equal(updatedB.user.color, '#7fb1d9')
  await A.client.waitFor('presence', (m) => m.onlineUsers.some((user) => user.id === alice.user.id && user.tag === '大厅测试'))

  A.client.send({ type: 'friend:request', to: bob.user.id })
  const outgoing = await A.client.waitFor('social:snapshot', (m) => m.social.outgoing.some((user) => user.id === bob.user.id))
  const incoming = await B.client.waitFor('social:snapshot', (m) => m.social.incoming.some((user) => user.id === alice.user.id))
  assert.equal(outgoing.social.incoming.length, 0)
  assert.equal(incoming.social.outgoing.length, 0)

  B.client.send({ type: 'friend:accept', from: alice.user.id })
  const acceptedA = await A.client.waitFor('social:snapshot', (m) => m.social.friends.some((user) => user.id === bob.user.id))
  const acceptedB = await B.client.waitFor('social:snapshot', (m) => m.social.friends.some((user) => user.id === alice.user.id))
  assert.equal(acceptedA.social.friends[0].id, bob.user.id)
  assert.equal(acceptedB.social.friends[0].id, alice.user.id)

  A.client.send({ type: 'dm:open', with: bob.user.id })
  const emptyHistory = await A.client.waitFor('dm:history')
  assert.equal(emptyHistory.with, bob.user.id)
  assert.deepEqual(emptyHistory.messages, [])

  A.client.send({ type: 'dm:send', to: bob.user.id, text: '私聊你好' })
  const dmA = await A.client.waitFor('dm:msg', (m) => m.message.text === '私聊你好')
  const dmB = await B.client.waitFor('dm:msg', (m) => m.message.text === '私聊你好')
  assert.equal(dmA.message.from, alice.user.id)
  assert.equal(dmB.message.to, bob.user.id)

  B.client.send({ type: 'dm:open', with: alice.user.id })
  const history = await B.client.waitFor('dm:history')
  assert.equal(history.messages.length, 1)
  assert.equal(history.messages[0].text, '私聊你好')

  A.client.send({ type: 'group:create', name: '测试群' })
  const created = await A.client.waitFor('social:snapshot', (m) => m.social.groups.length === 1)
  const groupId = created.social.groups[0].id
  assert.equal(created.social.groups[0].ownerId, alice.user.id)
  assert.equal(created.social.groups[0].members.length, 1)

  A.client.send({ type: 'group:invite', id: groupId, uid: bob.user.id })
  const invitedA = await A.client.waitFor('social:snapshot', (m) => m.social.groups.some((group) => group.id === groupId && group.members.length === 2))
  const invitedB = await B.client.waitFor('social:snapshot', (m) => m.social.groups.some((group) => group.id === groupId && group.members.length === 2))
  assert.equal(invitedA.social.groups[0].id, groupId)
  assert.equal(invitedB.social.groups[0].id, groupId)

  A.client.send({ type: 'group:send', id: groupId, text: '群里好' })
  const groupMsgA = await A.client.waitFor('group:msg', (m) => m.id === groupId)
  const groupMsgB = await B.client.waitFor('group:msg', (m) => m.id === groupId)
  assert.equal(groupMsgA.message.text, '群里好')
  assert.equal(groupMsgB.message.name, 'alice')

  B.client.send({ type: 'group:leave', id: groupId })
  const leftB = await B.client.waitFor('social:snapshot', (m) => m.social.groups.every((group) => group.id !== groupId))
  const leftA = await A.client.waitFor('social:snapshot', (m) => m.social.groups.some((group) => group.id === groupId && group.members.length === 1))
  assert.equal(leftB.social.groups.length, 0)
  assert.equal(leftA.social.groups[0].members[0].id, alice.user.id)

  A.client.send({ type: 'group:disband', id: groupId })
  const disbanded = await A.client.waitFor('social:snapshot', (m) => m.social.groups.length === 0)
  assert.equal(disbanded.social.groups.length, 0)

  A.client.send({ type: 'friend:remove', id: bob.user.id })
  const removedA = await A.client.waitFor('social:snapshot', (m) => m.social.friends.length === 0)
  await B.client.waitFor('social:snapshot', (m) => m.social.friends.length === 0)
  assert.equal(removedA.social.friends.length, 0)
})

test('avatars, logout revocation and invalid WebSocket auth', async (t) => {
  const { base, wsUrl } = await startServer(t)
  const alice = await register(base, 'alice')

  const avatarBody = { data: 'data:image/png;base64,' + Buffer.from('fake-png-data').toString('base64') }
  const uploaded = await request(base, 'POST', '/api/avatar', { body: avatarBody, token: alice.token })
  assert.equal(uploaded.status, 200)
  assert.equal(uploaded.data.avatarV, 1)

  const fetched = await fetch(`${base}/api/avatar/${alice.user.id}`)
  assert.equal(fetched.status, 200)
  assert.equal(fetched.headers.get('content-type'), 'image/png')
  assert.equal(await fetched.text(), 'fake-png-data')

  const reset = await request(base, 'POST', '/api/avatar', { body: { reset: true }, token: alice.token })
  assert.equal(reset.status, 200)
  assert.equal(reset.data.avatarV, 2)
  const afterReset = await fetch(`${base}/api/avatar/${alice.user.id}`)
  assert.equal(afterReset.status, 404)

  const live = await connectClient(wsUrl, alice.token)
  const logout = await request(base, 'POST', '/api/logout', { token: alice.token })
  assert.equal(logout.status, 200)
  const closed = await live.client.waitClose()
  assert.equal(closed.code, 4001)
  const afterLogout = await request(base, 'POST', '/api/auth', { body: { name: 'alice', password: '1234', mode: 'auto' } })
  assert.equal(afterLogout.status, 200)

  const bad = await TestClient.connect(wsUrl)
  bad.send({ type: 'auth', token: 'not-a-valid-token' })
  const authError = await bad.waitFor('error')
  assert.equal(authError.code, 'auth_failed')
  const badClose = await bad.waitClose()
  assert.equal(badClose.code, 4001)
})

test('compact clients receive presence deltas and compact room lists', async (t) => {
  const { base, wsUrl } = await startServer(t)
  const alice = await register(base, 'alice')
  const bob = await register(base, 'bob')
  const carol = await register(base, 'carol')

  const A = await connectClient(wsUrl, alice.token, { compact: true })
  assert.equal(A.auth.compact, true)
  assert.equal(A.auth.onlineCount, 1)
  assert.equal(A.auth.onlineTruncated, false)
  assert.equal(A.auth.onlineListLimit, 200)
  assert.deepEqual(A.auth.onlineUsers.map((user) => user.id), [alice.user.id])
  assert.equal('online' in A.auth, false)

  const B = await connectClient(wsUrl, bob.token, { compact: true })
  assert.equal(B.auth.onlineCount, 2)
  assert.equal(B.auth.onlineUsers.length, 2)
  const joinedDelta = await A.client.waitFor('presence:delta', (m) => m.joined.some((user) => user.id === bob.user.id))
  assert.equal(joinedDelta.onlineCount, 2)
  assert.equal(joinedDelta.left.length, 0)
  assert.equal(A.client.queue.some((message) => message.type === 'presence'), false)

  B.client.send({ type: 'room:create', name: '精简房' })
  const stateB = await B.client.waitFor('room:state', (m) => m.room?.name === '精简房')
  assert.equal(stateB.room.players.length, 1)
  const listA = await A.client.waitFor('room:list', (m) => m.rooms.some((room) => room.name === '精简房'))
  const compactRoom = listA.rooms.find((room) => room.name === '精简房')
  assert.equal(compactRoom.playerCount, 1)
  assert.equal('players' in compactRoom, false)

  A.client.send({ type: 'room:list' })
  const requested = await A.client.waitFor('room:list', (m) => m.rooms.some((room) => room.name === '精简房'))
  assert.equal('players' in requested.rooms.find((room) => room.name === '精简房'), false)

  const C = await connectClient(wsUrl, carol.token)
  assert.equal(C.auth.compact, undefined)
  assert.equal(C.auth.onlineCount, 3)
  assert.equal(C.auth.onlineUsers.length, 3)
  assert.equal(C.auth.online.length, 3)
  assert.deepEqual(
    C.auth.rooms.find((room) => room.name === '精简房').players.map((player) => player.id),
    [bob.user.id]
  )
  const carolDelta = await A.client.waitFor('presence:delta', (m) => m.joined.some((user) => user.id === carol.user.id))
  assert.equal(carolDelta.onlineCount, 3)
  assert.equal(A.client.queue.some((message) => message.type === 'presence'), false)

  C.client.send({ type: 'room:list' })
  const listC = await C.client.waitFor('room:list', (m) => m.rooms.some((room) => room.name === '精简房'))
  assert.deepEqual(
    listC.rooms.find((room) => room.name === '精简房').players.map((player) => player.id),
    [bob.user.id]
  )

  B.client.close()
  const leftA = await A.client.waitFor('presence:delta', (m) => m.left.includes(bob.user.id))
  assert.equal(leftA.onlineCount, 2)
  const presenceC = await C.client.waitFor('presence', (m) => !m.onlineUsers.some((user) => user.id === bob.user.id))
  assert.equal(presenceC.onlineUsers.length, 2)
})

test('compact handshake caps the online list and still includes the viewer', async (t) => {
  const { base, wsUrl } = await startServer(t, { compactOnlineListLimit: 1 })
  const alice = await register(base, 'alice')
  const bob = await register(base, 'bob')
  const A = await connectClient(wsUrl, alice.token, { compact: true })
  assert.equal(A.auth.onlineUsers.length, 1)
  assert.equal(A.auth.onlineTruncated, false)
  const B = await connectClient(wsUrl, bob.token, { compact: true })
  assert.equal(B.auth.onlineCount, 2)
  assert.equal(B.auth.onlineUsers.length, 1)
  assert.equal(B.auth.onlineTruncated, true)
  assert.equal(B.auth.onlineUsers[0].id, bob.user.id)
  assert.equal(B.auth.onlineListLimit, 1)
})
