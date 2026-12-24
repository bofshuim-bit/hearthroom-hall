import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { loadConfig, colorForName } from './config.js'
import { openDatabase } from './db.js'
import { HallRuntime, HallConnection } from './hall.js'
import {
  createSession,
  getUserByName,
  getUserByToken,
  publicUser,
  revokeSession
} from './auth.js'
import { hashPassword, hashToken, randomId, verifyPassword } from './security.js'
import { cleanDisplayName, cleanPassword } from './validation.js'

const VERSION = '0.1.0'

class HttpError extends Error {
  constructor(status, message, code = '') {
    super(message)
    this.status = status
    this.code = code
  }
}

function bearerToken(req) {
  const header = req.headers.authorization || ''
  const match = /^Bearer\s+(.+)$/i.exec(header)
  return match ? match[1].trim() : ''
}

function allowedOrigin(req, config) {
  if (config.corsOrigins.includes('*')) return '*'
  const origin = req.headers.origin
  return origin && config.corsOrigins.includes(origin) ? origin : null
}

function applyCors(req, res, config) {
  const origin = allowedOrigin(req, config)
  if (!origin) return
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  res.setHeader('Access-Control-Max-Age', '600')
}

function sendJson(res, status, payload) {
  const data = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store'
  })
  res.end(data)
}

async function readJsonBody(req, limitBytes) {
  const declared = Number(req.headers['content-length'] || 0)
  if (declared > limitBytes) throw new HttpError(413, '请求太大', 'body_too_large')
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limitBytes) throw new HttpError(413, '请求太大', 'body_too_large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('not an object')
    }
    return value
  } catch {
    throw new HttpError(400, '请求格式不正确', 'bad_json')
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
}

function fallbackStatusPage() {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hearthroom Hall</title>
<style>body{font-family:system-ui,sans-serif;max-width:680px;margin:12vh auto;padding:0 24px;line-height:1.6;color:#222}h1{font-size:1.6rem}code{background:#f1f1f1;padding:2px 6px;border-radius:4px}.muted{color:#666}</style>
<h1>Hearthroom Hall server</h1>
<p>服务正在运行。这个地址还没有放置网页客户端。</p>
<p class="muted">Health check: <a href="/api/health">/api/health</a></p>
</html>`
}

export function createHallServer({ config = loadConfig(), logger = console } = {}) {
  const db = openDatabase(config.dbPath)
  const runtime = new HallRuntime({ db, config, logger })
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })

  async function handleAuth(req, res) {
    const body = await readJsonBody(req, config.httpBodyLimitBytes)
    const name = cleanDisplayName(body.name)
    if (name.error) throw new HttpError(400, name.error, 'bad_name')
    const password = cleanPassword(body.password)
    if (password.error) throw new HttpError(400, password.error, 'bad_password')
    const mode = body.mode === 'register' ? 'register' : body.mode === 'login' ? 'login' : 'auto'
    const existing = getUserByName(db, name.value)

    if (mode === 'register' && existing) throw new HttpError(409, '这个名字已经被注册了', 'name_taken')
    if (mode === 'login' && !existing) throw new HttpError(404, '没有这个名字，请先注册', 'no_user')

    let userRow
    if (existing) {
      if (!(await verifyPassword(password.value, existing.password_salt, existing.password_hash, existing.password_algo))) {
        throw new HttpError(401, '密码不对', 'bad_password')
      }
      userRow = existing
    } else {
      const hashed = await hashPassword(password.value)
      let id = ''
      do {
        id = randomId(4)
      } while (db.prepare('SELECT 1 FROM users WHERE id = ?').get(id))
      const now = Date.now()
      try {
        db.prepare(`
          INSERT INTO users (id, name, password_hash, password_salt, password_algo, color, tag, avatar_version, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, '', 0, ?, ?)
        `).run(id, name.value, hashed.hash, hashed.salt, hashed.algo, colorForName(name.value), now, now)
      } catch (error) {
        if (/UNIQUE/i.test(String(error?.message || ''))) {
          throw new HttpError(409, '这个名字已经被注册了', 'name_taken')
        }
        throw error
      }
      userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(id)
    }

    const session = createSession(db, userRow.id, config.sessionTtlMs)
    sendJson(res, 200, { ok: true, token: session.token, user: publicUser(userRow) })
  }

  async function handleLogout(req, res) {
    const token = bearerToken(req)
    if (!token) throw new HttpError(401, '请先登录', 'auth_required')
    const session = db.prepare('SELECT token_hash FROM sessions WHERE token_hash = ?').get(hashToken(token))
    revokeSession(db, token)
    if (session) runtime.closeSession(session.token_hash, 4001)
    sendJson(res, 200, { ok: true })
  }

  async function handleAvatarUpload(req, res) {
    const token = bearerToken(req)
    const user = getUserByToken(db, token)
    if (!user) throw new HttpError(401, '请先登录', 'auth_required')
    const body = await readJsonBody(req, Math.ceil(config.avatarMaxBytes * 4 / 3) + 16 * 1024)

    if (body.reset) {
      db.prepare('DELETE FROM avatars WHERE user_id = ?').run(user.id)
    } else {
      const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(body.data || ''))
      if (!match) throw new HttpError(400, '头像需要是 PNG、JPEG、WebP 或 GIF', 'bad_avatar')
      const mime = match[1] === 'image/jpg' ? 'image/jpeg' : match[1]
      const bytes = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
      if (!bytes.length || bytes.length > config.avatarMaxBytes) {
        throw new HttpError(400, '头像文件太大或为空', 'bad_avatar')
      }
      db.prepare(`
        INSERT INTO avatars (user_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at
      `).run(user.id, mime, bytes, Date.now())
    }

    db.prepare('UPDATE users SET avatar_version = avatar_version + 1, updated_at = ? WHERE id = ?')
      .run(Date.now(), user.id)
    const row = db.prepare('SELECT avatar_version FROM users WHERE id = ?').get(user.id)
    runtime.notifyProfileChanged(user.id)
    sendJson(res, 200, { ok: true, avatarV: Number(row.avatar_version || 0) })
  }

  async function handleAvatarGet(req, res, uid) {
    const row = db.prepare('SELECT mime, data FROM avatars WHERE user_id = ?').get(uid)
    if (!row) throw new HttpError(404, '没有头像', 'not_found')
    const bytes = Buffer.from(row.data)
    res.writeHead(200, {
      'content-type': row.mime,
      'content-length': bytes.length,
      'cache-control': 'public, max-age=300'
    })
    res.end(bytes)
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '只支持 GET', 'method_not_allowed')
    let decoded
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      throw new HttpError(400, '路径格式不正确', 'bad_path')
    }
    if (decoded.includes('\0')) throw new HttpError(400, '路径格式不正确', 'bad_path')
    const requested = decoded === '/' ? '/index.html' : decoded
    const root = path.resolve(config.staticDir)
    let filePath = path.resolve(root, '.' + requested)
    if (filePath !== root && !filePath.startsWith(root + path.sep)) {
      throw new HttpError(404, 'Not found', 'not_found')
    }
    let stat
    try {
      stat = await fsp.stat(filePath)
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html')
        stat = await fsp.stat(filePath)
      }
    } catch {
      if (requested === '/index.html') {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store'
        })
        res.end(req.method === 'HEAD' ? undefined : fallbackStatusPage())
        return
      }
      throw new HttpError(404, 'Not found', 'not_found')
    }
    if (!stat.isFile()) throw new HttpError(404, 'Not found', 'not_found')
    const ext = path.extname(filePath).toLowerCase()
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=300'
    }
    res.writeHead(200, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(filePath)
      stream.on('error', reject)
      stream.on('end', resolve)
      stream.pipe(res)
    })
  }

  async function handleHttp(req, res) {
    applyCors(req, res, config)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    let url
    try {
      url = new URL(req.url, 'http://localhost')
    } catch {
      sendJson(res, 400, { ok: false, error: 'bad_url' })
      return
    }
    const pathname = url.pathname

    try {
      if (pathname === '/api/health') {
        if (req.method !== 'GET') throw new HttpError(405, '只支持 GET', 'method_not_allowed')
        const users = Number(db.prepare('SELECT COUNT(*) AS n FROM users').get().n)
        const rooms = Number(db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n)
        sendJson(res, 200, {
          ok: true,
          service: 'hearthroom-hall',
          version: VERSION,
          users,
          rooms,
          connections: runtime.clients.size,
          online: runtime.online.size,
          uptimeSec: Math.round((Date.now() - runtime.startedAt) / 1000)
        })
        return
      }

      if (pathname === '/api/auth') {
        if (req.method !== 'POST') throw new HttpError(405, '只支持 POST', 'method_not_allowed')
        await handleAuth(req, res)
        return
      }

      if (pathname === '/api/logout') {
        if (req.method !== 'POST') throw new HttpError(405, '只支持 POST', 'method_not_allowed')
        await handleLogout(req, res)
        return
      }

      if (pathname === '/api/avatar') {
        if (req.method !== 'POST') throw new HttpError(405, '只支持 POST', 'method_not_allowed')
        await handleAvatarUpload(req, res)
        return
      }

      if (pathname.startsWith('/api/avatar/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '只支持 GET', 'method_not_allowed')
        let uid
        try {
          uid = decodeURIComponent(pathname.slice('/api/avatar/'.length))
        } catch {
          throw new HttpError(400, '用户 ID 不正确', 'bad_uid')
        }
        await handleAvatarGet(req, res, uid)
        return
      }

      if (pathname === '/api/ice' || pathname === '/api/turn') {
        if (req.method !== 'POST') throw new HttpError(405, '只支持 POST', 'method_not_allowed')
        const token = bearerToken(req)
        const user = getUserByToken(db, token)
        if (!user) throw new HttpError(401, '请先登录', 'auth_required')
        sendJson(res, 200, { ok: true, iceServers: [] })
        return
      }

      if (pathname.startsWith('/api/')) {
        throw new HttpError(404, '接口不存在', 'not_found')
      }

      await serveStatic(req, res, pathname)
    } catch (error) {
      if (res.headersSent) {
        try { res.destroy() } catch {}
        return
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { ok: false, error: error.message, ...(error.code ? { code: error.code } : {}) })
        return
      }
      logger.error?.('[http] request failed:', error)
      sendJson(res, 500, { ok: false, error: '服务器内部错误' })
    }
  }

  const httpServer = http.createServer((req, res) => {
    handleHttp(req, res).catch((error) => {
      logger.error?.('[http] unhandled rejection:', error)
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: '服务器内部错误' })
      } else {
        try { res.destroy() } catch {}
      }
    })
  })
  httpServer.requestTimeout = 30_000
  httpServer.headersTimeout = 15_000
  httpServer.keepAliveTimeout = 5_000

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = ''
    try {
      pathname = new URL(req.url, 'http://localhost').pathname
    } catch {}
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    if (!config.corsOrigins.includes('*')) {
      const origin = req.headers.origin
      if (origin && !config.corsOrigins.includes(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        socket.destroy()
        return
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      new HallConnection(runtime, ws)
    })
  })

  let closing = null
  async function close() {
    if (closing) return closing
    closing = (async () => {
      runtime.shutdown()
      for (const client of wss.clients) {
        try { client.terminate() } catch {}
      }
      await new Promise((resolve) => wss.close(() => resolve()))
      httpServer.closeAllConnections?.()
      await new Promise((resolve) => httpServer.close(() => resolve()))
      db.close()
    })()
    return closing
  }

  function listen() {
    return new Promise((resolve, reject) => {
      const onError = (error) => {
        httpServer.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        httpServer.off('error', onError)
        resolve(httpServer.address())
      }
      httpServer.once('error', onError)
      httpServer.once('listening', onListening)
      httpServer.listen(config.port, config.host)
    })
  }

  return { httpServer, wss, db, runtime, config, listen, close }
}
