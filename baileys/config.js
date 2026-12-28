const { execFileSync } = require('node:child_process')
const path = require('node:path')

// La configuración se edita en config.py. Leerla una vez al iniciar Baileys.
const configPath = path.join(__dirname, '..', 'config.py')
const output = execFileSync('python3', ['-B', '-c', `
import json
import runpy
import sys

config = runpy.run_path(sys.argv[1])
url = config['STATUS_WEBHOOK_URL']
if not isinstance(url, str):
    raise ValueError('STATUS_WEBHOOK_URL en config.py debe ser un texto')
print(json.dumps({'STATUS_WEBHOOK_URL': url}))
`, configPath], { encoding: 'utf8', timeout: 10000 })

module.exports = JSON.parse(output)
