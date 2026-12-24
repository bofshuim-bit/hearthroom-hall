import crypto from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(crypto.scrypt)
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const KEY_BYTES = 64
const SCRYPT_ALGO = 'scrypt'

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const derived = await scryptAsync(password, salt, KEY_BYTES, SCRYPT_OPTIONS)
  return { salt, hash: derived.toString('hex'), algo: SCRYPT_ALGO }
}

function safeEqualHex(left, right) {
  const a = Buffer.from(String(left || ''), 'hex')
  const b = Buffer.from(String(right || ''), 'hex')
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b)
}

export async function verifyPassword(password, salt, hash, algo = SCRYPT_ALGO) {
  if (algo !== SCRYPT_ALGO) return false
  const derived = await scryptAsync(password, String(salt || ''), KEY_BYTES, SCRYPT_OPTIONS)
  return safeEqualHex(derived.toString('hex'), hash)
}

export function generateToken() {
  return crypto.randomBytes(32).toString('base64url')
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex')
}

export function randomId(bytes = 6) {
  return crypto.randomBytes(bytes).toString('hex')
}
