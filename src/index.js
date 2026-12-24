import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config.js'
import { createHallServer } from './server.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')

try {
  process.loadEnvFile(path.join(root, '.env'))
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}

const config = loadConfig(process.env)
const server = createHallServer({ config })

server.listen().then((address) => {
  const host = address.address === '::' ? '[::]' : address.address
  console.log(`[hall] listening on http://${host}:${address.port}`)
  console.log(`[hall] health: http://127.0.0.1:${address.port}/api/health`)
}).catch((error) => {
  console.error('[hall] failed to start:', error)
  process.exitCode = 1
})

let stopping = false
async function stop(signal) {
  if (stopping) return
  stopping = true
  console.log(`[hall] shutting down (${signal})`)
  try {
    await server.close()
  } finally {
    process.exit(0)
  }
}

process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))
