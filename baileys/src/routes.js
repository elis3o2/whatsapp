const express = require('express')
const multer = require('multer')
const fs = require('fs')
const path = require('path')
const { state, SESSION_ID } = require('./state')
const { isValidNumber, getRegisteredJid } = require('./jidUtils')
const { getStoredMessage, getStoredMessagesByJid } = require('./messageStore')
const { formatStoredMessage } = require('./messageUtils')
const { enqueue } = require('./queue')
const { sendText, sendFile, sendLocation } = require('./sender')

const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads')
fs.mkdirSync(uploadDir, { recursive: true })
const upload = multer({ dest: uploadDir, limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 } })
const router = express.Router()

function fail(message, statusCode = 400, code = -1) {
  const error = new Error(message)
  Object.assign(error, { statusCode, code })
  throw error
}

function validateNumber(numero) {
  if (!isValidNumber(numero)) fail('Número inválido: usar entre 7 y 15 dígitos con código de país', 400, -2)
}

function requireReady(req, res, next) {
  if (!state.clientReady || !state.sock?.ws?.isOpen) {
    return res.status(503).json({ code: -4, error: 'Sesión desconectada; no se inició el envío' })
  }
  next()
}

async function sendToNumber(req, res, action) {
  const numero = req.body.numero
  const result = await enqueue(async () => {
    const jid = await getRegisteredJid(numero)
    if (!jid) fail('Número sin WhatsApp', 422, -3)
    return action(jid)
  }, () => res.destroyed)
  res.json(formatStoredMessage(result))
}

router.get('/qr', (req, res) => {
  res.set('Cache-Control', 'no-store')
  if (!state.qr) return res.status(404).json({ error: 'No hay un QR pendiente para esta sesión' })
  res.type('png').send(state.qr)
})

router.get('/status', (req, res) => {
  const user = state.sock?.user
  res.json({
    session: SESSION_ID,
    state: state.clientReady && state.sock?.ws?.isOpen ? 'CONNECTED' : 'DISCONNECTED',
    qrAvailable: Boolean(state.qr),
    me: user ? { wid: user.id?.replace(/:\d+@/, '@').split('@')[0], pushName: user.name } : null,
  })
})

router.post('/enviar-mensaje', requireReady, upload.none(), async (req, res) => {
  const { numero, texto } = req.body || {}
  validateNumber(numero)
  if (typeof texto !== 'string' || !texto.trim()) fail('Falta texto')
  await sendToNumber(req, res, jid => sendText(jid, texto))
})

router.post('/enviar-archivo', requireReady, upload.single('archivo'), async (req, res) => {
  try {
    const { numero, texto = '' } = req.body || {}
    validateNumber(numero)
    if (!req.file) fail('Falta archivo')
    if (typeof texto !== 'string') fail('Texto inválido')
    await sendToNumber(req, res, async jid => {
      const buffer = await fs.promises.readFile(req.file.path)
      return sendFile(jid, buffer, req.file.mimetype || 'application/octet-stream', req.file.originalname, texto)
    })
  } finally {
    if (req.file) await fs.promises.rm(req.file.path, { force: true })
  }
})

router.post('/enviar-ubicacion', requireReady, upload.none(), async (req, res) => {
  const { numero, lat, lon } = req.body || {}
  validateNumber(numero)
  const latitude = typeof lat === 'number' || (typeof lat === 'string' && lat.trim()) ? Number(lat) : NaN
  const longitude = typeof lon === 'number' || (typeof lon === 'string' && lon.trim()) ? Number(lon) : NaN
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    fail('Coordenadas inválidas')
  }
  await sendToNumber(req, res, jid => sendLocation(jid, latitude, longitude))
})

router.get(['/estado/:id/:numero', '/estado'], (req, res) => {
  const id = req.params.id || req.query.messageId || req.query.id
  const numero = req.params.numero || req.query.numero
  validateNumber(numero)
  if (typeof id !== 'string' || !id) fail('Falta id del mensaje')
  const row = getStoredMessage(id)
  if (!row || row.numero !== numero) fail('Mensaje no encontrado', 404, -4)
  res.json(formatStoredMessage(row))
})

router.get(['/get_mensajes/:numero', '/get_mensajes'], (req, res) => {
  const numero = req.params.numero || req.query.numero
  validateNumber(numero)
  res.json(getStoredMessagesByJid(numero).map(formatStoredMessage))
})

module.exports = router
