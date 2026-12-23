import json
import os
import re

# JSON opcional, por ejemplo: {"a":3021,"b":3022,"bot":3005}.
SESSIONS_PORT = json.loads(os.environ['WA_SESSIONS']) if 'WA_SESSIONS' in os.environ else {
    chr(ord('a') + index): 3021 + index for index in range(10)
}
if not isinstance(SESSIONS_PORT, dict) or not SESSIONS_PORT or not all(
    re.fullmatch(r'[a-zA-Z0-9_-]+', name)
    and type(port) is int and 1 <= port <= 65535
    for name, port in SESSIONS_PORT.items()
):
    raise ValueError('WA_SESSIONS debe mapear nombres de sesión a puertos válidos')
if len(set(SESSIONS_PORT.values())) != len(SESSIONS_PORT):
    raise ValueError('Cada sesión debe tener un puerto distinto')
SESSIONS = list(SESSIONS_PORT)
HOST = os.getenv('WA_BACKEND_HOST', '127.0.0.1')
FORWARD_TIMEOUT = float(os.getenv('FORWARD_TIMEOUT', '30'))
CONNECT_TIMEOUT = float(os.getenv('CONNECT_TIMEOUT', '2'))
MAX_BODY_BYTES = 21 * 1024 * 1024
HOP_BY_HOP_HEADERS = {
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade',
}
