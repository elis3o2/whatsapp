const SESSION_ID = process.env.SESSION_ID || 'default'
const PORT = Number(process.env.PORT || 3005)
if (!/^[a-zA-Z0-9_-]+$/.test(SESSION_ID)) throw new Error('SESSION_ID inválido')
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT inválido')

const state = {
  sock: null,
  clientReady: false,
  qr: null,
  reconnectAttempts: 0,
  stopping: false,
}

module.exports = { state, SESSION_ID, PORT }
