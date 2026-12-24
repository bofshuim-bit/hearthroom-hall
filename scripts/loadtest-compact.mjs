#!/usr/bin/env node
/**
 * Local smoke-load test for the compact protocol.
 * Starts a temporary server, seeds users and opens real WebSocket connections.
 * This is a loopback test on the current machine, not a test of the phone,
 * a tunnel, or a production network.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { openDatabase } from '../src/db.js'
import { createSession } from '../src/auth.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const count = Number.parseInt(process.argv[2] || '200', 10)
if (!Number.isInteger(count) || count < 1 || count > 5000) {
  console.error('Usage: node scripts/loadtest-compact.mjs [clients: 1..5000]')
  process.exit(1)
}

const dbPath = path.join(os.tmpdir(), `hearthroom-hall-load-${process.pid}-${Date.now()}.sqlite`)
const dbFiles = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]
let child = null
let clients = []

function waitForListening(server) {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => reject(new Error('temporary server did not start in time')), 15_000)
    server.stdout.on('data', (chunk) => {
      stdout += chunk
      const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
    server.stderr.on('data', (chunk) => { stderr += chunk })
    server.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`temporary server exited (${code})\n${stderr}\n${stdout}`))
    })
  })
}

function connect(wsUrl, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { ws.terminate() } catch {}
      reject(new Error('auth timeout'))
    }, 30_000)
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token, compact: true })))
    ws.on('message', (data) => {
      let message
      try { message = JSON.parse(data.toString()) } catch { return }
      if (message.type === 'presence:delta') {
        counters.deltas += 1
      } else if (message.type === 'hall:msg' && message.message?.text === hallMarker) {
        counters.hallReceived += 1
      } else if (message.type === 'auth:ok') {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(ws)
      } else if (message.type === 'error') {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`ws error: ${JSON.stringify(message)}`))
      }
    })
    ws.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
  })
}

let hallMarker = ''
const counters = { deltas: 0, hallReceived: 0 }

try {
  const db = openDatabase(dbPath)
  const now = Date.now()
  const insert = db.prepare(`
    INSERT INTO users (id, name, password_hash, password_salt, password_algo, color, tag, avatar_version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '', 0, ?, ?)
  `)
  const tokens = []
  db.exec('BEGIN')
  for (let i = 0; i < count; i += 1) {
    const id = i.toString(16).padStart(8, '0')
    insert.run(id, `load-${String(i).padStart(5, '0')}`, 'x', 'x', 'scrypt', '#e7c47c', now, now)
    tokens.push(createSession(db, id, 24 * 3600 * 1000).token)
  }
  db.exec('COMMIT')
  db.close()

  child = spawn(process.execPath, ['src/index.js'], {
    cwd: projectRoot,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', DB_PATH: dbPath, HEARTBEAT_MS: '300000' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const port = await waitForListening(child)
  const wsUrl = `ws://127.0.0.1:${port}/ws`

  const started = performance.now()
  let cursor = 0
  let fatal = null
  const workers = Array.from({ length: 25 }, async () => {
    while (!fatal) {
      const index = cursor
      cursor += 1
      if (index >= count) return
      try {
        clients.push(await connect(wsUrl, tokens[index]))
      } catch (error) {
        fatal = error
        return
      }
    }
  })
  await Promise.all(workers)
  if (fatal) throw fatal
  const connectMs = performance.now() - started
  await new Promise((resolve) => setTimeout(resolve, 1500))

  hallMarker = `load-${Date.now()}`
  counters.hallReceived = 0
  const hallStarted = performance.now()
  clients[0].send(JSON.stringify({ type: 'hall:send', text: hallMarker }))
  const deadline = Date.now() + 30_000
  while (counters.hallReceived < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const hallLatencyMs = performance.now() - hallStarted
  console.log(JSON.stringify({
    clients: count,
    connectMs: Math.round(connectMs),
    presenceDeltas: counters.deltas,
    hallDelivered: counters.hallReceived,
    hallLatencyMs: Math.round(hallLatencyMs),
    loopback: true,
    note: 'local compact-mode smoke load; not phone, tunnel or production capacity'
  }))
  if (counters.hallReceived < count) process.exitCode = 2
} catch (error) {
  console.error('Load test failed:', error?.stack || error)
  process.exitCode = 1
} finally {
  for (const ws of clients) {
    try { ws.close(1000) } catch {}
  }
  await new Promise((resolve) => setTimeout(resolve, 300))
  if (child) {
    try { child.kill() } catch {}
  }
  await new Promise((resolve) => setTimeout(resolve, 500))
  for (const file of dbFiles) {
    try { fs.unlinkSync(file) } catch {}
  }
}
