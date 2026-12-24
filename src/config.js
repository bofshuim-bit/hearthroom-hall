import path from 'node:path';
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const PROJECT_ROOT = path.resolve(here, '..')

export const COLORS = [
  '#e7c47c', '#b8a7e8', '#e29a86', '#a8b7e8', '#d4a7e3',
  '#e0a85c', '#7fb1d9', '#dc9cb8', '#9ec7dc', '#f0d6a0'
]

function hashString(value) {
  let hash = 0
  const text = String(value || '')
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  }
  return hash
}

export function colorForName(name) {
  return COLORS[hashString(name) % COLORS.length]
}

function integer(value, fallback, min, max) {
  const parsed = Number.parseInt(value ?? '', 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

export function loadConfig(env = process.env, overrides = {}) {
  const origins = String(env.CORS_ORIGINS || '*').split(',').map((item) => item.trim()).filter(Boolean)
  const dbValue = env.DB_PATH || './data/hall.sqlite'
  const config = {
    host: env.HOST || '::',
    port: integer(env.PORT, 8787, 0, 65535),
    dbPath: dbValue === ':memory:' ? dbValue : path.resolve(PROJECT_ROOT, dbValue),
    staticDir: env.STATIC_DIR ? path.resolve(PROJECT_ROOT, env.STATIC_DIR) : path.join(PROJECT_ROOT, 'public'),
    corsOrigins: origins.length ? origins : ['*'],
    maxRooms: integer(env.MAX_ROOMS, 200, 1, 100000),
    maxRoomPlayers: integer(env.MAX_ROOM_PLAYERS, 12, 2, 100),
    roomNameMax: integer(env.ROOM_NAME_MAX, 24, 1, 64),
    groupNameMax: integer(env.GROUP_NAME_MAX, 30, 1, 64),
    messageMaxLen: integer(env.MESSAGE_MAX_LEN, 500, 1, 5000),
    hallHistoryLimit: integer(env.HALL_HISTORY_LIMIT, 100, 0, 1000),
    roomHistoryLimit: integer(env.ROOM_HISTORY_LIMIT, 100, 0, 500),
    dmHistoryLimit: integer(env.DM_HISTORY_LIMIT, 100, 0, 500),
    groupHistoryLimit: integer(env.GROUP_HISTORY_LIMIT, 100, 0, 500),
    sessionTtlMs: integer(env.SESSION_TTL_DAYS, 30, 1, 3650) * 24 * 60 * 60 * 1000,
    avatarMaxBytes: integer(env.AVATAR_MAX_BYTES, 2 * 1024 * 1024, 1024, 20 * 1024 * 1024),
    httpBodyLimitBytes: integer(env.HTTP_BODY_LIMIT_BYTES, 64 * 1024, 1024, 10 * 1024 * 1024),
    heartbeatMs: integer(env.HEARTBEAT_MS, 30_000, 5000, 300000),
    compactOnlineListLimit: integer(env.COMPACT_ONLINE_LIST_LIMIT, 200, 0, 1000)
  }
  return { ...config, ...overrides }
}
