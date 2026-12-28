const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { EventEmitter } = require('events')
const Database = require('better-sqlite3')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-api-test-'))
process.env.MESSAGE_DB_PATH = path.join(temp, 'messages.db')
process.env.UPLOAD_DIR = path.join(temp, 'uploads')
process.env.SESSION_ID = 'test'
require('../config').STATUS_WEBHOOK_URL = ''
const app = require('../src/app')
const { state } = require('../src/state')
const { db, storeMessage, getStoredMessage, updateAck } = require('../src/messageStore')
const { registerMessageHandlers } = require('../src/baileysClient')
const { enqueue } = require('../src/queue')
const numero = '5491100000000'
let server, base, sequence = 0, sent

function socket() {
  return {
    user: { id: '5491199999999:1@s.whatsapp.net', name: 'Test' },
    ws: { isOpen: true }, ev: new EventEmitter(),
    onWhatsApp: async n => [{ exists: true, jid: `${n}@s.whatsapp.net` }],
    sendMessage: async (jid, content) => {
      sent.push({ jid, content })
      const message = content.text !== undefined ? { conversation: content.text }
        : content.location ? { locationMessage: content.location }
          : { documentMessage: { caption: content.caption || '' } }
      return { key: { id: `message-${++sequence}`, fromMe: true, remoteJid: jid },
        message, status: 2, messageTimestamp: 1700000000 }
    },
  }
}
async function json(url, body) {
  const response = await fetch(base + url, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { response, body: await response.json() }
}

before(async () => {
  server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
beforeEach(() => {
  db.prepare('DELETE FROM mensaje').run()
  state.sock = socket(); state.clientReady = true; state.stopping = false; state.qr = null; sent = []
  registerMessageHandlers(state.sock)
})
after(async () => {
  await new Promise(resolve => server.close(resolve))
  db.close()
  fs.rmSync(temp, { recursive: true, force: true })
})

test('la base nueva contiene únicamente mensajes', () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)
  assert.deepEqual(tables, ['mensaje'])
})

test('envía texto, conserva datos y consulta estado e historial sin conexión', async () => {
  const result = await json('/enviar-mensaje', { numero, texto: 'Prueba' })
  assert.equal(result.response.status, 200)
  assert.equal(sent.length, 1)
  assert.equal(result.body.from, '5491199999999')
  assert.equal(result.body.estado, 'ENVIADO')
  const id = result.body.id
  state.clientReady = false; state.sock = null
  const status = await json(`/estado/${id}/${numero}`)
  assert.equal(status.response.status, 200)
  assert.equal(status.body.id, id)
  assert.equal(status.body.body, 'Prueba')
  assert.equal(status.body.time, '2023-11-14T22:13:20.000Z')
  const history = await json(`/get_mensajes?numero=${numero}`)
  assert.equal(history.body[0].id, id)
  assert.equal(history.body[0].fromMe, true)
  assert.equal((await json(`/get_mensajes/${numero}`)).body[0].id, id)
  assert.equal((await json(`/estado/${id}/5491100000001`)).response.status, 404)
})

test('ACK de entrega/lectura es consistente, no retrocede y persiste', async () => {
  const { body } = await json('/enviar-mensaje', { numero, texto: 'Estado' })
  const key = { id: body.id, remoteJid: numero + '@s.whatsapp.net', fromMe: true }
  state.sock.ev.emit('messages.update', [{ key, update: { status: 4 } }])
  state.sock.ev.emit('message-receipt.update', [{ key, receipt: { readTimestamp: 1 } }])
  state.sock.ev.emit('message-receipt.update', [{ key, receipt: { receiptTimestamp: 1 } }])
  state.sock.ev.emit('messages.upsert', { messages: [{ key, status: 1, message: { conversation: 'Estado' } }] })
  const result = await json(`/estado?id=${body.id}&numero=${numero}`)
  assert.equal(result.body.ack, 4); assert.equal(result.body.estado, 'LEIDO')
  const reopened = new Database(process.env.MESSAGE_DB_PATH, { readonly: true })
  assert.equal(reopened.prepare('SELECT ack FROM mensaje WHERE id=?').get(body.id).ack, 4)
  reopened.close()
})

test('recibo adelantado no se pierde y error puede reemplazar pendiente', () => {
  updateAck('early', 4)
  storeMessage(numero + '@s.whatsapp.net', { key: { id: 'early', fromMe: true }, status: 1 })
  assert.equal(getStoredMessage('early').ack, 4)
  storeMessage(numero, { key: { id: 'failed', fromMe: true }, status: 1 })
  updateAck('failed', 0)
  assert.equal(getStoredMessage('failed').ack, 0)
})

test('el estado de conexión usa isOpen y el QR no permanece después de retirarlo', async () => {
  assert.equal((await json('/status')).body.state, 'CONNECTED')
  assert.equal((await json('/qr')).response.status, 404)
  state.qr = Buffer.from('test-png')
  const qr = await fetch(base + '/qr')
  assert.equal(qr.status, 200)
  assert.equal(qr.headers.get('content-type'), 'image/png')
  assert.equal(qr.headers.get('cache-control'), 'no-store')
  state.qr = null; state.sock.ws.isOpen = false
  assert.equal((await json('/status')).body.state, 'DISCONNECTED')
})

test('valida texto/número y distingue fallo de consulta de número inexistente', async () => {
  assert.equal((await json('/enviar-mensaje', { numero: 'abcdefghijklm', texto: 'x' })).response.status, 400)
  assert.equal((await json('/enviar-mensaje', { numero, texto: '  ' })).response.status, 400)
  state.sock.onWhatsApp = async () => { throw new Error('conexión interrumpida') }
  assert.equal((await json('/enviar-mensaje', { numero, texto: 'x' })).response.status, 500)
  state.sock.onWhatsApp = async () => []
  assert.equal((await json('/enviar-mensaje', { numero, texto: 'x' })).response.status, 422)
  state.clientReady = false
  const unavailable = await json('/enviar-mensaje', { numero, texto: 'x' })
  assert.equal(unavailable.response.status, 503); assert.equal(unavailable.body.code, -4)
  assert.equal(sent.length, 0)
})

test('acepta coordenadas cero y rechaza valores fuera de rango', async () => {
  assert.equal((await json('/enviar-ubicacion', { numero, lat: 0, lon: 0 })).response.status, 200)
  assert.deepEqual(sent[0].content.location, { degreesLatitude: 0, degreesLongitude: 0 })
  for (const lat of [null, '', false, 91, 'no']) {
    assert.equal((await json('/enviar-ubicacion', { numero, lat, lon: 10 })).response.status, 400)
  }
  assert.equal(sent.length, 1)
})

test('envía archivos y limpia temporales incluso con número inválido o inexistente', async () => {
  async function upload(number) {
    const form = new FormData()
    form.append('numero', number); form.append('texto', 'Adjunto')
    form.append('archivo', new Blob(['prueba'], { type: 'text/plain' }), 'prueba.txt')
    const response = await fetch(base + '/enviar-archivo', { method: 'POST', body: form })
    await response.arrayBuffer()
    // El cleanup del finally puede terminar después de que el cliente recibe la respuesta.
    for (let i = 0; i < 20 && fs.readdirSync(process.env.UPLOAD_DIR).length; i++) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.deepEqual(fs.readdirSync(process.env.UPLOAD_DIR), [])
    return response.status
  }
  assert.equal(await upload(numero), 200)
  assert.equal(sent[0].content.caption, 'Adjunto')
  assert.equal(await upload('invalid'), 400)
  state.sock.onWhatsApp = async () => []
  assert.equal(await upload(numero), 422)
})

test('la cola serializa y cancela pendientes sin iniciar el envío', async () => {
  let release
  const barrier = new Promise(resolve => { release = resolve })
  const order = []
  const first = enqueue(async () => { order.push('first'); await barrier; order.push('done') })
  const second = enqueue(async () => { order.push('second') })
  const third = enqueue(async () => { order.push('cancelled') }, () => true)
  const rejected = assert.rejects(third, { statusCode: 499 })
  assert.deepEqual(order, ['first'])
  release(); await Promise.all([first, second, rejected])
  assert.deepEqual(order, ['first', 'done', 'second'])
})

test('no quedan endpoints de flujos ni esperas', async () => {
  for (const url of ['/start_flow', '/esperar', '/respuesta']) {
    const response = await fetch(base + url, { method: url === '/respuesta' ? 'GET' : 'POST' })
    await response.arrayBuffer(); assert.equal(response.status, 404)
  }
})
