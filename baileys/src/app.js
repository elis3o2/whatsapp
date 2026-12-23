const express = require('express')
const routes = require('./routes')

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '1mb' }))
app.use(express.urlencoded({ extended: false, limit: '1mb' }))
app.use(routes)
app.get('/', (req, res) => res.json({ ok: true }))
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  const status = error.code === 'LIMIT_FILE_SIZE' ? 413
    : error.name === 'MulterError' ? 400
      : error.statusCode || error.status || 500
  if (status >= 500) console.error('Error de API:', error.message)
  res.status(status).json({
    code: typeof error.code === 'number' ? error.code : -5,
    error: status === 500 ? 'Falló la operación; no reenviar automáticamente' : error.message,
  })
})

module.exports = app
