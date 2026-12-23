const { state } = require('./state')
const { storeMessage } = require('./messageStore')

async function send(jid, content) {
  const sent = await state.sock.sendMessage(jid, content)
  if (!sent?.key?.id) throw new Error('WhatsApp no devolvió un identificador')
  return storeMessage(jid, { ...sent, key: { ...sent.key, remoteJid: jid, fromMe: true } })
}

function sendText(jid, text) {
  return send(jid, { text })
}

function sendFile(jid, buffer, mimeType, filename, caption = '') {
  let content
  if (mimeType.startsWith('image/')) content = { image: buffer, caption, fileName: filename }
  else if (mimeType.startsWith('video/')) content = { video: buffer, caption, fileName: filename }
  else if (mimeType.startsWith('audio/')) content = { audio: buffer, mimetype: mimeType, fileName: filename }
  else content = { document: buffer, mimetype: mimeType, fileName: filename, caption }
  return send(jid, content)
}

function sendLocation(jid, lat, lon) {
  return send(jid, { location: { degreesLatitude: lat, degreesLongitude: lon } })
}

module.exports = { sendText, sendFile, sendLocation }
