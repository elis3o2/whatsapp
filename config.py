import os
import re

# Puertos por sesión. Cada entrada indica el SESSION_ID y el PORT de su instancia.
# Para agregar, quitar o cambiar sesiones, editar este mapa y reiniciar el balanceador.
SESSIONS_PORT = {
    'a': 3021,
    'b': 3022,
    'c': 3023,
    'd': 3024,
    'e': 3025,
    'f': 3026,
    'g': 3027,
    'h': 3028,
    'i': 3029,
    'j': 3030,
}
if not isinstance(SESSIONS_PORT, dict) or not SESSIONS_PORT or not all(
    re.fullmatch(r'[a-zA-Z0-9_-]+', name)
    and type(port) is int and 1 <= port <= 65535
    for name, port in SESSIONS_PORT.items()
):
    raise ValueError('SESSIONS_PORT en config.py debe mapear nombres de sesión a puertos válidos')
if len(set(SESSIONS_PORT.values())) != len(SESSIONS_PORT):
    raise ValueError('Cada sesión debe tener un puerto distinto')
SESSIONS = list(SESSIONS_PORT)
# Dirección de las instancias Baileys. Editar aquí y reiniciar el balanceador.
HOST = '127.0.0.1'
# URL que recibe los POST con cambios de estado. Vacía desactiva los webhooks.
# Después de cambiarla, reiniciar las instancias Baileys.
STATUS_WEBHOOK_URL = ''
FORWARD_TIMEOUT = float(os.getenv('FORWARD_TIMEOUT', '30'))
CONNECT_TIMEOUT = float(os.getenv('CONNECT_TIMEOUT', '2'))
MAX_BODY_BYTES = 21 * 1024 * 1024
HOP_BY_HOP_HEADERS = {
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade',
}
