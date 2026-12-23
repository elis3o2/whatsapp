const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const Database = require('better-sqlite3')

test('una base anterior conserva mensajes y agrega el remitente sin crear tablas de negocio', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-migration-test-'))
  const filename = path.join(directory, 'legacy.db')
  try {
    const old = new Database(filename)
    old.exec(`CREATE TABLE mensaje (
      id TEXT PRIMARY KEY, numero TEXT NOT NULL, from_me INTEGER NOT NULL DEFAULT 0,
      ack INTEGER NOT NULL DEFAULT 0, datetime_envio INTEGER NOT NULL,
      timestamp INTEGER NOT NULL, body TEXT
    )`)
    old.prepare('INSERT INTO mensaje VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'existing-message', '5491100000000', 1, 4, 1700000000, 1700000000, 'Mensaje anterior'
    )
    old.close()
    const run = spawnSync(process.execPath, ['-e', "const {db}=require('./src/db'); db.close()"], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, SESSION_ID: 'migration', MESSAGE_DB_PATH: filename },
      encoding: 'utf8',
    })
    assert.equal(run.status, 0, run.stderr)
    const migrated = new Database(filename, { readonly: true })
    const row = migrated.prepare('SELECT * FROM mensaje').get()
    assert.equal(row.id, 'existing-message')
    assert.equal(row.ack, 4)
    assert.equal(row.body, 'Mensaje anterior')
    assert.equal(row.remitente, '')
    assert.deepEqual(migrated.prepare("SELECT name FROM sqlite_master WHERE type='table'").all(), [{ name: 'mensaje' }])
    migrated.close()
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
