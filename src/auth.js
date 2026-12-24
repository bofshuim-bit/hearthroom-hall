import { generateToken, hashToken } from './security.js'

export function publicUser(row, extra = {}) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    tag: row.tag || '',
    avatarV: Number(row.avatar_version || 0),
    ...extra
  }
}

export function getUserById(db, id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(String(id || '')) || null
}

export function getUserByName(db, name) {
  return db.prepare('SELECT * FROM users WHERE name = ?').get(String(name || '')) || null
}

export function getUserByToken(db, token, now = Date.now()) {
  if (!token) return null
  const row = db.prepare(`
    SELECT u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(token), now)
  return row || null
}

export function createSession(db, userId, ttlMs, now = Date.now()) {
  const token = generateToken()
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, now, now + ttlMs)
  return { token, expiresAt: now + ttlMs }
}

export function revokeSession(db, token) {
  return db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
}

export function revokeAllSessionsForUser(db, userId) {
  return db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
}
