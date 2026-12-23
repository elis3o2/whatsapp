// Cada instancia conserva únicamente mensajes y estados en su propia base.
const path = require('path')
const Database = require('better-sqlite3')
const { SESSION_ID } = require('./state')

const db = new Database(process.env.MESSAGE_DB_PATH || path.join(__dirname, `messages_${SESSION_ID}.db`))
db.pragma('journal_mode = WAL')
db.pragma('busy_timeout = 5000')
db.exec(`
  CREATE TABLE IF NOT EXISTS mensaje (
    id TEXT PRIMARY KEY,
    numero TEXT NOT NULL,
    from_me INTEGER NOT NULL DEFAULT 0,
    ack INTEGER NOT NULL DEFAULT 1,
    datetime_envio INTEGER NOT NULL,
    timestamp INTEGER NOT NULL,
    body TEXT,
    remitente TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_mensaje_numero ON mensaje(numero);
  CREATE INDEX IF NOT EXISTS idx_mensaje_timestamp ON mensaje(timestamp);
`)
// Conserva los mensajes de las bases anteriores.
if (!db.prepare('PRAGMA table_info(mensaje)').all().some(column => column.name === 'remitente')) {
  db.exec("ALTER TABLE mensaje ADD COLUMN remitente TEXT NOT NULL DEFAULT ''")
}

const insertMensaje = db.prepare(`
  INSERT INTO mensaje (id, numero, from_me, ack, datetime_envio, timestamp, body, remitente)
  VALUES (@id, @numero, @from_me, @ack, @datetime_envio, @timestamp, @body, @remitente)
  ON CONFLICT(id) DO UPDATE SET
    ack = CASE WHEN excluded.ack = 0 AND mensaje.ack <= 1 THEN 0
               ELSE MAX(mensaje.ack, excluded.ack) END,
    body = CASE WHEN excluded.body != '' THEN excluded.body ELSE mensaje.body END,
    remitente = CASE WHEN excluded.remitente != '' THEN excluded.remitente ELSE mensaje.remitente END
`)
const getMensajeById = db.prepare('SELECT * FROM mensaje WHERE id = ?')
const getMensajesByNumero = db.prepare('SELECT * FROM mensaje WHERE numero = ? ORDER BY timestamp DESC, id DESC LIMIT 100')
const updateMensaje = db.prepare(`
  UPDATE mensaje SET ack = CASE WHEN @ack = 0 AND ack <= 1 THEN 0 ELSE MAX(ack, @ack) END
  WHERE id = @id
`)

module.exports = { db, insertMensaje, getMensajeById, getMensajesByNumero, updateMensaje }
