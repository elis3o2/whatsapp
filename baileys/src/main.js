const app = require('./app')
const { PORT, SESSION_ID } = require('./state')
const { db, statusWebhook } = require('./messageStore')
const { initBaileys, attemptReconnect, stopBaileys } = require('./baileysClient')

// El balanceador es el punto de acceso público; las instancias son locales.
const host = process.env.BIND_HOST || '127.0.0.1'
const server = app.listen(PORT, host, () => {
  console.log(`Baileys ${SESSION_ID}: http://${host}:${PORT}`)
  statusWebhook.start()
  initBaileys().catch(error => {
    console.error('Error iniciando WhatsApp:', error.message)
    attemptReconnect()
  })
})

let stopping = false
function shutdown() {
  if (stopping) return
  stopping = true
  stopBaileys()
  server.close(async () => {
    await statusWebhook.stop()
    db.close()
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 10000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
