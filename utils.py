import threading

import httpx
from fastapi.responses import Response, JSONResponse
from config import SESSIONS, SESSIONS_PORT, HOST, FORWARD_TIMEOUT, CONNECT_TIMEOUT, HOP_BY_HOP_HEADERS

send_count_lock = threading.Lock()
session_send_count = {session: 0 for session in SESSIONS}
session_inflight = {session: 0 for session in SESSIONS}


def filter_headers(headers, response=False):
    connection_tokens = {
        value.strip().lower() for value in headers.get('connection', '').split(',')
    }
    excluded = HOP_BY_HOP_HEADERS | connection_tokens | {'host', 'content-length'}
    if response:
        # httpx entrega el contenido descomprimido; Starlette recalcula su longitud.
        excluded |= {'content-encoding'}
    return {key: value for key, value in headers.items() if key.lower() not in excluded}


def _client():
    return httpx.AsyncClient(
        trust_env=False,
        timeout=httpx.Timeout(FORWARD_TIMEOUT, connect=CONNECT_TIMEOUT),
    )


def _reserve_session(preferred, attempted):
    with send_count_lock:
        available = [session for session in SESSIONS if session not in attempted]
        if not available:
            return None
        selected = preferred if preferred in available else min(
            available, key=lambda session: session_send_count[session] + session_inflight[session]
        )
        session_inflight[selected] += 1
        return selected


def _response(response):
    return Response(
        content=response.content,
        status_code=response.status_code,
        headers=filter_headers(response.headers, response=True),
    )


async def forward_request(method, path, headers, params, body, preferred=None):
    attempted = set()
    async with _client() as client:
        while (session := _reserve_session(preferred, attempted)) is not None:
            attempted.add(session)
            try:
                response = await client.request(
                    method, f'http://{HOST}:{SESSIONS_PORT[session]}{path}',
                    headers=filter_headers(headers), params=params, content=body,
                )
                # Sólo este error garantiza que Baileys no inició el envío.
                if response.status_code == 503:
                    try:
                        if response.json().get('code') == -4:
                            continue
                    except (ValueError, AttributeError):
                        pass
                if 200 <= response.status_code < 300:
                    with send_count_lock:
                        session_send_count[session] += 1
                return _response(response)
            except (httpx.ConnectError, httpx.ConnectTimeout):
                # No se estableció conexión: se puede intentar otra instancia.
                continue
            except httpx.RequestError:
                # Podría haberse enviado. No repetir automáticamente en otra sesión.
                return JSONResponse({
                    'code': -9,
                    'error': 'No se pudo confirmar el resultado del envío',
                    'session': session,
                    'resultado': 'desconocido',
                    'reenviar': False,
                }, status_code=504)
            finally:
                with send_count_lock:
                    session_inflight[session] -= 1
    return JSONResponse({'code': -8, 'error': 'No hay sesiones disponibles'}, status_code=502)


async def request_session(method, path, headers, params, session):
    async with _client() as client:
        try:
            response = await client.request(
                method, f'http://{HOST}:{SESSIONS_PORT[session]}{path}',
                headers=filter_headers(headers), params=params,
            )
            return _response(response)
        except httpx.RequestError:
            return JSONResponse({
                'code': -7, 'error': 'Instancia no disponible', 'session': session,
            }, status_code=502)
