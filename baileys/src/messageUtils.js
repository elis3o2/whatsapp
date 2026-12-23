const { SESSION_ID } = require('./state')

// Escala nativa de Baileys. OK indica que la API procesó la operación;
// estado/ack indican el avance real del mensaje.
const ACK_NAMES = ['ERROR', 'PENDIENTE', 'ENVIADO', 'ENTREGADO', 'LEIDO', 'REPRODUCIDO']

function formatStoredMessage(row) {
  return {
    code: 0,
    id: row.id,
    status: 'OK',
    ack: row.ack,
    estado: ACK_NAMES[row.ack] || 'DESCONOCIDO',
    from: row.from_me ? row.remitente : row.numero,
    to: row.from_me ? row.numero : row.remitente,
    time: new Date(row.datetime_envio * 1000).toISOString(),
    session: SESSION_ID,
    body: row.body || '',
    fromMe: Boolean(row.from_me),
  }
}

module.exports = { formatStoredMessage }
