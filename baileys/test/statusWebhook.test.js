const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const Database = require('better-sqlite3')
const { createStatusWebhook } = require('../src/statusWebhook')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-webhook-test-'))
const numero = '5491100000000'
let receiver, api, base, endpoint, received, respond
let store, state, registerMessageHandlers

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

async function until(predicate, timeout = 5000) {
  const limit = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() > limit) throw new Error('Tiempo agotado esperando el webhook')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function message(id = 'message', ack = 2) {
  return { key: { id, fromMe: true, remoteJid: `${numero}@s.whatsapp.net` },
    status: ack, messageTimestamp: 1700000000, message: { conversation: 'Prueba de estado' } }
}

function pending() {
  return store.db.prepare('SELECT * FROM mensaje_webhook ORDER BY id').all()
}

before(async () => {
  receiver = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    received.push({ body, headers: req.headers, method: req.method })
    respond(req, res)
  })
  endpoint = await listen(receiver)
  process.env.MESSAGE_DB_PATH = path.join(temp, 'messages.db')
  process.env.UPLOAD_DIR = path.join(temp, 'uploads')
  require('../config').STATUS_WEBHOOK_URL = endpoint + '/estados'
  // Una variable de entorno antigua no debe reemplazar la URL del archivo.
  process.env.STATUS_WEBHOOK_URL = 'url-invalida-ignorada'
  process.env.STATUS_WEBHOOK_TOKEN = 'test-token'
  process.env.STATUS_WEBHOOK_TIMEOUT_MS = '250'
  store = require('../src/messageStore')
  ;({ state } = require('../src/state'))
  ;({ registerMessageHandlers } = require('../src/baileysClient'))
  api = http.createServer(require('../src/app'))
  base = await listen(api)
})

beforeEach(async () => {
  await store.statusWebhook.stop()
  store.db.prepare('DELETE FROM mensaje_webhook').run()
  store.db.prepare('DELETE FROM mensaje').run()
  received = []
  respond = (req, res) => { res.writeHead(204); res.end() }
  state.stopping = false
  state.clientReady = true
  state.sock = { ev: new EventEmitter(), ws: { isOpen: true }, user: { id: '5491199999999:1@s.whatsapp.net' } }
  registerMessageHandlers(state.sock)
})

after(async () => {
  await store.statusWebhook.stop()
  await Promise.all([api, receiver].map(server => new Promise(resolve => server.close(resolve))))
  store.db.close()
  fs.rmSync(temp, { recursive: true, force: true })
})

test('envía exactamente la consulta de estado, como POST JSON con sesión y autenticación opcional', async () => {
  store.storeMessage(numero, message())
  assert.equal(pending().length, 0, 'registrar el primer estado no es una modificación')
  state.sock.ev.emit('message-receipt.update', [{ key: message().key, receipt: { receiptTimestamp: 1 } }])
  const expected = await (await fetch(`${base}/estado/message/${numero}`)).json()
  store.statusWebhook.start()
  await until(() => received.length === 1 && pending().length === 0)
  assert.deepEqual(received[0].body, expected)
  assert.equal(received[0].body.ack, 3)
  assert.equal(received[0].method, 'POST')
  assert.equal(received[0].headers['content-type'], 'application/json')
  assert.equal(received[0].headers.authorization, 'Bearer test-token')
  assert.ok(received[0].headers['x-webhook-id'])
})

test('conserva cada transición y omite recibos duplicados o atrasados', async () => {
  store.storeMessage(numero, message())
  store.updateAck('message', 3)
  store.updateAck('message', 3)
  state.sock.ev.emit('messages.update', [{ key: message().key, update: { status: 4 } }])
  state.sock.ev.emit('message-receipt.update', [{ key: message().key, receipt: { readTimestamp: 1 } }])
  store.updateAck('message', 2)
  assert.equal(pending().length, 2)
  store.statusWebhook.start()
  await until(() => received.length === 2 && pending().length === 0)
  assert.deepEqual(received.map(event => event.body.ack), [3, 4])
  assert.notEqual(received[0].headers['x-webhook-id'], received[1].headers['x-webhook-id'])
})

test('también notifica cambios de upsert, errores y recibos anteriores al guardado', () => {
  store.storeMessage(numero, message('upsert', 2))
  state.sock.ev.emit('messages.upsert', { messages: [message('upsert', 4)] })
  store.storeMessage(numero, message('failed', 1))
  store.updateAck('failed', 0)
  store.updateAck('early', 4)
  assert.equal(pending().length, 2)
  store.storeMessage(numero, message('early', 2))
  const snapshots = pending().map(event => JSON.parse(event.payload))
  assert.deepEqual(snapshots.map(event => [event.id, event.ack]), [['upsert', 4], ['failed', 0], ['early', 4]])
  assert.ok(snapshots.every(event => event.body === 'Prueba de estado'))
})

test('guarda mensaje y notificación juntos: si falla la cola se revierte el cambio', () => {
  store.storeMessage(numero, message())
  store.db.exec(`CREATE TRIGGER reject_webhook BEFORE INSERT ON mensaje_webhook
    BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END`)
  try {
    assert.throws(() => store.updateAck('message', 3), /fallo simulado/)
    assert.equal(store.getStoredMessage('message').ack, 2)
    assert.equal(pending().length, 0)
  } finally {
    store.db.exec('DROP TRIGGER reject_webhook')
  }
})

test('un fallo HTTP reintenta el mismo evento sin bloquear estados ni cambiar su contenido', async () => {
  respond = (req, res) => { res.writeHead(received.length === 1 ? 500 : 204); res.end() }
  store.storeMessage(numero, message())
  store.statusWebhook.start()
  store.updateAck('message', 3)
  await until(() => pending()[0]?.attempts === 1)
  store.updateAck('message', 4)
  const current = await (await fetch(`${base}/estado/message/${numero}`)).json()
  assert.equal(current.ack, 4)
  await until(() => received.length === 3 && pending().length === 0)
  assert.deepEqual(received.map(event => event.body.ack), [3, 3, 4])
  assert.deepEqual(received[0].body, received[1].body)
  assert.equal(received[0].headers['x-webhook-id'], received[1].headers['x-webhook-id'])
})

test('el timeout deja el aviso pendiente y se puede recuperar al reiniciar el worker', async () => {
  respond = () => {} // El receptor acepta la conexión pero no responde.
  store.storeMessage(numero, message())
  store.statusWebhook.start()
  store.updateAck('message', 3)
  await until(() => pending()[0]?.attempts === 1)
  await store.statusWebhook.stop()
  assert.equal(pending().length, 1)
  respond = (req, res) => { res.writeHead(204); res.end() }
  store.statusWebhook.start()
  await until(() => received.length === 2 && pending().length === 0)
  assert.equal(received[0].headers['x-webhook-id'], received[1].headers['x-webhook-id'])
})

test('la cola sobrevive a cerrar y reabrir la base, y no necesita token', async () => {
  const filename = path.join(temp, 'restart.db')
  const firstDb = new Database(filename)
  const firstWorker = createStatusWebhook({ db: firstDb, url: endpoint })
  firstWorker.enqueue({ id: 'persisted', numero, from_me: 1, ack: 4, datetime_envio: 1700000000,
    remitente: '5491199999999', body: 'Persistente' })
  await firstWorker.stop()
  firstDb.close()
  const secondDb = new Database(filename)
  const secondWorker = createStatusWebhook({ db: secondDb, url: endpoint })
  try {
    secondWorker.start()
    await until(() => received.length === 1 && secondDb.prepare('SELECT count(*) AS n FROM mensaje_webhook').get().n === 0)
    assert.equal(received[0].body.id, 'persisted')
    assert.equal(received[0].headers.authorization, undefined)
  } finally {
    await secondWorker.stop()
    secondDb.close()
  }
})

test('sin configuración no crea cola; rechaza URLs o tiempos inválidos', async () => {
  const db = new Database(':memory:')
  try {
    const disabled = createStatusWebhook({ db })
    disabled.enqueue({}); disabled.start(); await disabled.stop()
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all(), [])
    for (const url of ['incorrecta', 'ftp://example.com', 'http://user:secret@example.com']) {
      assert.throws(() => createStatusWebhook({ db, url }), /STATUS_WEBHOOK_URL/)
    }
    assert.throws(() => createStatusWebhook({ db, url: endpoint, timeoutMs: 0 }), /STATUS_WEBHOOK_TIMEOUT_MS/)
  } finally {
    db.close()
  }
})

test('un redirect no reenvía la notificación a otro destino', async () => {
  respond = (req, res) => { res.writeHead(302, { Location: endpoint + '/otro' }); res.end() }
  store.storeMessage(numero, message())
  store.statusWebhook.start()
  store.updateAck('message', 3)
  await until(() => pending()[0]?.attempts === 1)
  await store.statusWebhook.stop()
  assert.equal(received.length, 1)
  assert.equal(pending().length, 1)
})
