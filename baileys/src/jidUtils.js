const { state } = require('./state')

function normalizeJid(jid) {
  return typeof jid === 'string' ? jid.replace(/:\d+@/, '@').split('@')[0] : ''
}

function isValidNumber(numero) {
  return typeof numero === 'string' && /^[1-9]\d{6,14}$/.test(numero)
}

async function getRegisteredJid(numero) {
  // Un error de conexión no significa que el número no tenga WhatsApp.
  const [result] = await state.sock.onWhatsApp(numero)
  return result?.exists ? result.jid : null
}

module.exports = { normalizeJid, isValidNumber, getRegisteredJid }
