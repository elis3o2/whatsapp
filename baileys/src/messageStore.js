const { db, insertMensaje, getMensajeById, getMensajesByNumero, updateMensaje } = require('./db')
const { normalizeJid } = require('./jidUtils')
const { state } = require('./state')
const { createStatusWebhook } = require('./statusWebhook')
const { STATUS_WEBHOOK_URL } = require('../config')

const statusWebhook = createStatusWebhook({
  db,
  url: STATUS_WEBHOOK_URL.trim(),
  token: process.env.STATUS_WEBHOOK_TOKEN || '',
  timeoutMs: Number(process.env.STATUS_WEBHOOK_TIMEOUT_MS || 10000),
})

// Un recibo puede llegar antes de que sendMessage termine de devolver el mensaje.
const pendingAcks = new Map()
function mergeAck(current, next) {
  return next === 0 && current <= 1 ? 0 : Math.max(current, next)
}

const saveMessage = db.transaction((values, initialAck, hadPendingAck) => {
  const previous = getStoredMessage(values.id)
  insertMensaje.run(values)
  const current = getStoredMessage(values.id)
  const changed = previous ? previous.ack !== current.ack : hadPendingAck && initialAck !== current.ack
  if (changed) statusWebhook.enqueue(current)
  return current
})

const saveAck = db.transaction((id, ack) => {
  const previous = getStoredMessage(id)
  if (!previous) return false
  updateMensaje.run({ id, ack })
  const current = getStoredMessage(id)
  if (previous.ack !== current.ack) statusWebhook.enqueue(current)
  return true
})

function storeMessage(jid, msg) {
  if (!jid || !msg?.key?.id) return null
  const body = msg.message?.conversation
    || msg.message?.extendedTextMessage?.text
    || msg.message?.imageMessage?.caption
    || msg.message?.videoMessage?.caption
    || msg.message?.documentMessage?.caption
    || ''
  const timestamp = Number(msg.messageTimestamp) || Math.floor(Date.now() / 1000)
  const initialAck = msg.status ?? 1
  let ack = initialAck
  if (pendingAcks.has(msg.key.id)) ack = mergeAck(ack, pendingAcks.get(msg.key.id))
  const saved = saveMessage({
    id: msg.key.id,
    numero: normalizeJid(jid),
    from_me: msg.key.fromMe ? 1 : 0,
    ack,
    datetime_envio: timestamp,
    timestamp,
    body,
    remitente: normalizeJid(state.sock?.user?.id),
  }, initialAck, pendingAcks.has(msg.key.id))
  pendingAcks.delete(msg.key.id)
  statusWebhook.wake()
  return saved
}

function getStoredMessage(id) {
  return getMensajeById.get(id) || null
}

function getStoredMessagesByJid(jid) {
  return getMensajesByNumero.all(normalizeJid(jid))
}

function updateAck(id, ack) {
  if (!id || !Number.isInteger(ack) || ack < 0 || ack > 5) return
  if (!saveAck(id, ack)) {
    const previous = pendingAcks.get(id)
    pendingAcks.set(id, previous === undefined ? ack : mergeAck(previous, ack))
    if (pendingAcks.size > 1000) pendingAcks.delete(pendingAcks.keys().next().value)
  }
  statusWebhook.wake()
}

module.exports = { db, storeMessage, getStoredMessage, getStoredMessagesByJid, updateAck, statusWebhook }
