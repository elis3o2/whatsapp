const { randomUUID } = require('node:crypto')
const { formatStoredMessage } = require('./messageUtils')

// La cola comparte la transacción que cambia el mensaje. Cada fila conserva
// la respuesta de /estado en ese instante, aunque luego llegue otro estado.
function createStatusWebhook({
  db,
  url = '',
  token = '',
  timeoutMs = 10000,
  retryBaseMs = 1000,
  fetchImpl = globalThis.fetch,
  onError = message => console.error(message),
}) {
  if (!url) return { enqueue() {}, wake() {}, start() {}, async stop() {} }
  let endpoint
  try { endpoint = new URL(url) } catch { throw new Error('STATUS_WEBHOOK_URL debe ser una URL HTTP o HTTPS válida') }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error('STATUS_WEBHOOK_URL debe usar HTTP o HTTPS sin credenciales en la URL')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw new Error('STATUS_WEBHOOK_TIMEOUT_MS debe estar entre 1 y 60000')
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS mensaje_webhook (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0
    )
  `)
  const insert = db.prepare('INSERT INTO mensaje_webhook (event_id, payload) VALUES (?, ?)')
  const first = db.prepare('SELECT * FROM mensaje_webhook ORDER BY id LIMIT 1')
  const remove = db.prepare('DELETE FROM mensaje_webhook WHERE id = ?')
  const retry = db.prepare('UPDATE mensaje_webhook SET attempts = ?, next_attempt_at = ? WHERE id = ?')
  let started = false
  let timer = null
  let processing = null
  let controller = null

  function enqueue(row) {
    insert.run(randomUUID(), JSON.stringify(formatStoredMessage(row)))
  }

  function wake() {
    if (!started || timer || processing) return
    const event = first.get()
    if (!event) return
    const delay = Math.max(0, event.next_attempt_at - Date.now())
    timer = setTimeout(() => {
      timer = null
      processing = deliver().catch(() => {
        // Una falla local no debe convertirse en un rechazo sin manejar.
        onError('[webhook] No se pudo procesar la cola; se conserva para reintentar')
      }).finally(() => {
        processing = null
        wake()
      })
    }, Math.min(delay, 60000))
    timer.unref()
  }

  async function deliver() {
    while (started) {
      const event = first.get()
      if (!event || event.next_attempt_at > Date.now()) return
      controller = new AbortController()
      const deadline = setTimeout(() => controller?.abort(), timeoutMs)
      let failure
      try {
        const response = await fetchImpl(endpoint.href, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Webhook-Id': event.event_id,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: event.payload,
          redirect: 'manual',
          signal: controller.signal,
        })
        await response.body?.cancel()
        if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`)
      } catch (error) {
        failure = error
      } finally {
        clearTimeout(deadline)
        controller = null
      }
      // Al apagar, un envío incierto queda pendiente y conserva el mismo id.
      if (!started) return
      if (!failure) {
        remove.run(event.id)
        continue
      }
      const attempts = event.attempts + 1
      const delay = Math.min(60000, retryBaseMs * 2 ** Math.min(attempts - 1, 16))
      retry.run(attempts, Date.now() + delay, event.id)
      // No registrar URL, token ni contenido del mensaje.
      onError(`[webhook] Notificación ${event.event_id} pendiente; intento ${attempts} fallido`)
      return
    }
  }

  function start() {
    started = true
    wake()
  }

  async function stop() {
    started = false
    if (timer) clearTimeout(timer)
    timer = null
    controller?.abort()
    await processing
  }

  return { enqueue, wake, start, stop }
}

module.exports = { createStatusWebhook }
