# API de mensajería con Baileys

Una API Python recibe las solicitudes y balancea los envíos entre varias instancias de Baileys. Cada instancia tiene su sesión de WhatsApp, su puerto y una base SQLite que guarda solamente mensajes y sus estados.

Se mantienen texto, archivos, ubicaciones, historial, estados y vinculación por QR. Se quitaron los flujos conversacionales, personas, domicilios, vínculos, las versiones de `whatsapp-web.js` y la configuración `ecosystem`.

## Instalación

Requiere Python 3.10+ y Node.js 20.19+ compatible con las dependencias del lockfile.

Desde la carpeta del proyecto:

```bash
python3 -m venv env
env/bin/python -m pip install -r requirements.txt
npm ci --prefix baileys
```

## Iniciar varias instancias sin ecosystem

En una terminal por instancia:

```bash
SESSION_ID=a PORT=3021 npm --prefix baileys start
```

```bash
SESSION_ID=b PORT=3022 npm --prefix baileys start
```

En otra terminal, iniciar el balanceador:

```bash
env/bin/python -m uvicorn core-server:app --host 0.0.0.0 --port 3000
```

Las sesiones y sus puertos se configuran únicamente en el mapa `SESSIONS_PORT` de `config.py`, con una entrada por sesión. El archivo incluye las sesiones `a` a `j`, con puertos `3021` a `3030`. Para usar solamente las dos instancias del ejemplo, dejar únicamente las entradas `'a': 3021` y `'b': 3022`.

Para agregar una sesión, añadir su entrada (por ejemplo, `'bot': 3005`) y abrir una instancia con el mismo nombre y puerto (`SESSION_ID=bot PORT=3005 npm --prefix baileys start`). Reiniciar el balanceador después de modificar `config.py`.

Cada `SESSION_ID` debe ser único. No ejecutar dos procesos sobre la misma sesión/base. Las instancias escuchan en `127.0.0.1`; el punto de entrada para los clientes es el balanceador. `BIND_HOST` permite cambiar la interfaz de una instancia. La dirección que usa el balanceador se configura únicamente en `HOST` dentro de `config.py`; después de cambiarla, reiniciar el balanceador.

Si WhatsApp requiere un proxy, configurar `HTTPS_PROXY` en el entorno de las instancias. No hay credenciales incorporadas en el código. Las conexiones locales del balanceador ignoran los proxies del entorno.

## Vincular WhatsApp

Escanear el QR que aparece en la terminal de la instancia desde WhatsApp → Dispositivos vinculados. También se puede abrir `http://localhost:3000/qr/a`: el QR se devuelve como imagen PNG mientras hay una vinculación pendiente. Una vez conectado, `/qr/a` devuelve 404.

Consultar `http://localhost:3000/status-all` para ver todas las sesiones. Las credenciales existentes de Baileys en `baileys/.auth_<sesión>/` se siguen usando.

## Endpoints del balanceador

| Método | Ruta | Función |
|---|---|---|
| POST | `/enviar-mensaje` | JSON: `numero`, `texto`, `session` opcional |
| POST | `/enviar-archivo?session=a` | Multipart: `numero`, `archivo`, `texto` opcional; máximo 20 MiB por archivo |
| POST | `/enviar-ubicacion` | JSON: `numero`, `lat`, `lon`, `session` opcional |
| GET | `/estado/{session}/{id}/{numero}` | Estado persistido de un mensaje |
| GET | `/get_mensajes?session=a&numero=...` | Últimos 100 mensajes de ese número en la instancia |
| GET | `/status/{session}` | Estado de conexión de una instancia |
| GET | `/status-all` | Estado de conexión de todas las instancias |
| GET | `/qr/{session}` | QR pendiente de vinculación |
| GET | `/debug` | Contadores de envíos y solicitudes en curso |
| GET | `/docs` | Documentación interactiva de la API |

Los números llevan código de país, entre 7 y 15 dígitos, sin `+`, espacios ni guiones.

```bash
curl http://localhost:3000/enviar-mensaje \
  -H 'Content-Type: application/json' \
  -d '{"numero":"5491100000000","texto":"Hola","session":"a"}'
```

La respuesta incluye `id`, `session`, `ack`, `estado`, `from`, `to`, `time` y `body`. Para consultar después, usar la sesión **devuelta**, que puede diferir de la preferida si hubo una instancia no disponible:

```bash
curl http://localhost:3000/estado/a/ID_DEVUELTO/5491100000000
```

Las fechas se expresan en ISO 8601 UTC (`Z`). `status: "OK"` significa que la API procesó la operación; `ack` y `estado` describen el avance real:

| ack | estado |
|---|---|
| 0 | ERROR |
| 1 | PENDIENTE |
| 2 | ENVIADO: aceptado por el servidor de WhatsApp |
| 3 | ENTREGADO |
| 4 | LEIDO |
| 5 | REPRODUCIDO |

La lectura depende de los recibos que WhatsApp proporcione. Las consultas funcionan con la sesión de WhatsApp desconectada mientras el proceso de la instancia siga disponible. Los mensajes y estados sobreviven al reinicio de la instancia.

## Notificaciones de cambios de estado

Configurar `STATUS_WEBHOOK_URL` únicamente en el archivo `config.py` de la raíz del proyecto:

```python
STATUS_WEBHOOK_URL = 'https://mi-servidor.example/estados-whatsapp'
```

Después, iniciar o reiniciar cada instancia Baileys:

```bash
SESSION_ID=a PORT=3021 npm --prefix baileys start
```

Todas las instancias usan la URL de ese archivo; la variable de entorno `STATUS_WEBHOOK_URL` ya no se lee. Baileys ejecuta `python3` una vez al iniciar para leer `config.py`, por lo que Python debe estar disponible también donde se ejecutan las instancias. La notificación incluye `session`, por lo que el receptor puede distinguirlas. Con `STATUS_WEBHOOK_URL = ''`, las notificaciones están desactivadas.

Cada cambio real del estado guardado genera un **POST con `Content-Type: application/json`**. El cuerpo es exactamente la respuesta de `/estado/{session}/{id}/{numero}` en el momento del cambio, sin envoltorios ni campos adicionales:

```json
{
  "code": 0,
  "id": "ID_DEL_MENSAJE",
  "status": "OK",
  "ack": 3,
  "estado": "ENTREGADO",
  "from": "5491199999999",
  "to": "5491100000000",
  "time": "2026-12-22T14:00:00.000Z",
  "session": "a",
  "body": "Hola",
  "fromMe": true
}
```

`time` sigue siendo la fecha de envío del mensaje, igual que en la consulta. No se notifica la primera inserción de un mensaje ni los recibos repetidos o atrasados que no cambian el estado. Si un recibo se adelantó al guardado del mensaje, se notifica el estado actualizado cuando se dispone de sus datos.

El receptor debe responder con un código **2xx**. Los avisos se guardan junto con el cambio de estado en una cola SQLite (`mensaje_webhook`) de la misma instancia. Se entregan en orden y se reintentan ante fallos HTTP, de red o timeout, con esperas de 1, 2, 4 segundos, hasta un máximo de 60 segundos entre intentos. Un aviso fallido mantiene los siguientes en espera; no bloquea el envío ni la consulta de mensajes. Los pendientes se recuperan al reiniciar la instancia.

Un reintento puede repetir una notificación si el receptor la procesó pero se perdió su respuesta. La cabecera **`X-Webhook-Id`** identifica el evento y se mantiene en todos sus intentos: usarla para evitar procesarlo dos veces. Cada aviso conserva el estado de su momento, aunque el mensaje ya haya avanzado a otro estado.

Opciones adicionales mediante variables de entorno:

- `STATUS_WEBHOOK_TOKEN`: si se configura, envía `Authorization: Bearer <token>`.
- `STATUS_WEBHOOK_TIMEOUT_MS`: tiempo máximo por intento; 10000 ms por defecto, entre 1 y 60000.

Los cambios de configuración requieren reiniciar la instancia. Al quitar la URL, los pendientes se conservan pero no se entregan y no se generan nuevos avisos. Al habilitarla otra vez, los pendientes se envían a la URL actualmente configurada. La conexión al endpoint es directa y no sigue redirecciones HTTP.

## Balanceo y errores

El balanceador elige la instancia con menos envíos exitosos más solicitudes en curso. `session` es una preferencia. Las consultas siempre van a la instancia indicada y no cambian de sesión.

Sólo se intenta otra instancia si no se pudo establecer conexión o si Baileys responde `503` con `code: -4`, confirmando que no inició el envío. Un error de lectura/escritura o un timeout después de conectar devuelve `504`, `resultado: "desconocido"`, `reenviar: false` y la sesión involucrada. No se repite automáticamente porque el mensaje podría haberse enviado. Los errores `500` tampoco se reintentan.

La cola de envío es en memoria: no reanuda envíos pendientes después de un reinicio. El registro SQLite conserva los mensajes enviados y sus estados. Los contadores de balanceo son por proceso; ejecutar un único worker de Uvicorn para compartir ese reparto entre todas las solicitudes.

## Archivos y configuración

- `core-server.py`, `utils.py`, `config.py`: API y balanceador Python.
- `baileys/src/`: API de cada instancia y conexión con WhatsApp.
- `config.py`: sesiones, puertos, dirección de las instancias y URL de destino de los webhooks.
- `baileys/config.js`: lectura automática de la URL desde `config.py`; no requiere edición.
- `baileys/src/messages_<sesión>.db`: base de mensajes. `MESSAGE_DB_PATH` permite cambiarla.
- `baileys/.auth_<sesión>/`: credenciales de la sesión.
- `baileys/uploads/`: archivos temporales; se eliminan al terminar o rechazar la operación.
- `FORWARD_TIMEOUT`: espera HTTP del balanceador, 30 segundos por defecto.
- `CONNECT_TIMEOUT`: espera de conexión a cada instancia, 2 segundos por defecto.

## Pruebas

```bash
npm test --prefix baileys
env/bin/python -B -m unittest discover -s tests -v
```

Usan conexiones WhatsApp simuladas, una base temporal y solicitudes HTTP locales. No envían mensajes reales.
