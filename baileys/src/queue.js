const { state } = require('./state')

const sendQueue = []
let processingQueue = false

function unavailable() {
  const error = new Error('Sesión desconectada; no se inició el envío')
  error.statusCode = 503
  error.code = -4
  return error
}

async function processQueue() {
  if (processingQueue) return
  processingQueue = true
  try {
    while (sendQueue.length > 0) {
      const item = sendQueue.shift()
      try {
        if (item.cancelled()) {
          const error = new Error('Solicitud cancelada antes del envío')
          error.statusCode = 499
          throw error
        }
        if (!state.clientReady || !state.sock?.ws?.isOpen) throw unavailable()
        item.resolve(await item.taskFn())
      } catch (error) {
        item.reject(error)
      }
    }
  } finally {
    processingQueue = false
  }
}

function enqueue(taskFn, cancelled = () => false) {
  if (sendQueue.length >= 100) return Promise.reject(unavailable())
  return new Promise((resolve, reject) => {
    sendQueue.push({ taskFn, cancelled, resolve, reject })
    void processQueue()
  })
}

module.exports = { enqueue }
