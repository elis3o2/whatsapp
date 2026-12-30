const fs = require('fs')
const path = require('path')
const QRCode = require('qrcode')
const pino = require('pino')
const { state, SESSION_ID } = require('./state')
const { storeMessage, updateAck } = require('./messageStore')

let reconnectTimer = null
let connecting = null

function attemptReconnect() {
  if (state.stopping || reconnectTimer) return
  const delay = Math.min(30000, 2000 * ++state.reconnectAttempts)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    initBaileys().catch(error => {
      console.error('No se pudo conectar:', error.message)
      attemptReconnect()
    })
  }, delay)
}

// Se exporta por separado para probar eventos sin conectar a WhatsApp.
function registerMessageHandlers(sock) {
  const safely = handler => data => {
    if (state.sock !== sock || state.stopping) return
    try { handler(data) } catch (error) { console.error('Error guardando mensaje/estado:', error.message) }
  }
  sock.ev.on('messages.upsert', safely(({ messages }) => {
    for (const msg of messages) {
      const jid = msg.key?.remoteJidAlt || msg.key?.remoteJid
      if (jid && !jid.endsWith('@g.us') && jid !== 'status@broadcast') storeMessage(jid, msg)
    }
  }))
  sock.ev.on('messages.update', safely(updates => {
    for (const { key, update } of updates) {
      if (key.fromMe !== false && update.status !== undefined) updateAck(key.id, update.status)
    }
  }))
  sock.ev.on('message-receipt.update', safely(updates => {
    for (const { key, receipt } of updates) {
      if (key.fromMe === false) continue
      const ack = receipt.playedTimestamp ? 5 : receipt.readTimestamp ? 4 : receipt.receiptTimestamp ? 3 : null
      if (ack !== null) updateAck(key.id, ack)
    }
  }))
}

async function connect() {
  const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = await import('@whiskeysockets/baileys')
  const authDir = path.join(__dirname, '..', `.auth_${SESSION_ID}`)
  const { state: auth, saveCreds } = await useMultiFileAuthState(authDir)
  if (state.stopping) return
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
  const agent = proxy ? new (await import('https-proxy-agent')).HttpsProxyAgent(proxy) : undefined
  state.clientReady = false
  state.qr = null
  const previous = state.sock
  state.sock = null
  previous?.end(undefined)
  const sock = makeWASocket({
    auth,
    agent,
    fetchAgent: agent,
    logger: pino({ level: process.env.LOG_LEVEL || 'warn' }),
    syncFullHistory: false,
    markOnlineOnConnect: false,
  })
  state.sock = sock
  registerMessageHandlers(sock)
  sock.ev.on('creds.update', () => {
    if (state.sock === sock && !state.stopping) saveCreds().catch(error => console.error('Error guardando sesión:', error.message))
  })
  sock.ev.on('connection.update', update => {
    void (async () => {
      if (state.sock !== sock || state.stopping) return
      const { connection, lastDisconnect, qr } = update
      if (qr) {
        const [png, terminalQr] = await Promise.all([
          QRCode.toBuffer(qr),
          QRCode.toString(qr, { type: 'terminal', small: true }),
        ])
        if (state.sock === sock && !state.clientReady && !state.stopping) {
          state.qr = png
          console.log(`Sesión ${SESSION_ID}: QR disponible en /qr`)
          console.log(terminalQr)
        }
      }
      if (connection === 'open') {
        state.clientReady = true
        state.qr = null
        state.reconnectAttempts = 0
        if (reconnectTimer) clearTimeout(reconnectTimer)
        reconnectTimer = null
        console.log(`Sesión ${SESSION_ID} conectada`)
      }
      if (connection === 'close') {
        state.clientReady = false
        state.qr = null
        state.sock = null
        const code = lastDisconnect?.error?.output?.statusCode
        if (code === DisconnectReason.loggedOut) {
          // La sesión ya fue invalidada por WhatsApp. La siguiente conexión solicita un QR.
          await fs.promises.rm(authDir, { recursive: true, force: true })
        }
        attemptReconnect()
      }
    })().catch(error => {
      console.error('Error de conexión:', error.message)
      attemptReconnect()
    })
  })
}

function initBaileys() {
  if (state.stopping) return Promise.resolve()
  if (!connecting) connecting = connect().finally(() => { connecting = null })
  return connecting
}

function stopBaileys() {
  state.stopping = true
  state.clientReady = false
  state.qr = null
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = null
  const sock = state.sock
  state.sock = null
  sock?.end(undefined)
}

module.exports = { initBaileys, attemptReconnect, stopBaileys, registerMessageHandlers }
