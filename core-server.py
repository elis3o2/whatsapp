import asyncio
import json

from fastapi import FastAPI, Request, HTTPException, Query
from config import SESSIONS, SESSIONS_PORT, MAX_BODY_BYTES
from models import CommonSuccessModel, EnviarMensajeModel, EnviarUbicacionModel, Numero
from utils import forward_request, request_session, send_count_lock, session_send_count, session_inflight

app = FastAPI(
    title='API de mensajería WhatsApp',
    description='Balanceador de múltiples instancias Baileys para envío y consulta de mensajes y estados.',
    version='2.0.0',
)


def validate_session(session):
    if session not in SESSIONS_PORT:
        raise HTTPException(400, detail={'code': -6, 'error': 'Sesión desconocida'})
    return session


async def forward_send(request, preferred=None):
    preferred = preferred or request.query_params.get('session')
    if preferred is not None:
        validate_session(preferred)
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise HTTPException(413, detail='El cuerpo de la solicitud supera el límite de 21 MiB')
        chunks.append(chunk)
    return await forward_request(
        'POST', request.url.path, dict(request.headers), dict(request.query_params),
        b''.join(chunks), preferred,
    )


@app.post('/enviar-mensaje', response_model=CommonSuccessModel, tags=['mensajería'])
async def enviar_mensaje(payload: EnviarMensajeModel, request: Request):
    return await forward_send(request, payload.session)


@app.post('/enviar-archivo', tags=['mensajería'])
async def enviar_archivo(request: Request):
    # Multipart con archivo, numero y texto opcional. session se recibe por query.
    return await forward_send(request)


@app.post('/enviar-ubicacion', response_model=CommonSuccessModel, tags=['mensajería'])
async def enviar_ubicacion(payload: EnviarUbicacionModel, request: Request):
    return await forward_send(request, payload.session)


@app.get('/estado/{session}/{id}/{numero}', response_model=CommonSuccessModel, tags=['consultas'])
async def estado(session: str, id: str, numero: Numero, request: Request):
    validate_session(session)
    return await request_session('GET', '/estado', dict(request.headers), {'id': id, 'numero': numero}, session)


@app.get('/get_mensajes', response_model=list[CommonSuccessModel], tags=['consultas'])
async def get_mensajes(request: Request, numero: Numero, session: str = Query(...)):
    validate_session(session)
    return await request_session('GET', '/get_mensajes', dict(request.headers), {'numero': numero}, session)


@app.get('/qr/{session}', tags=['consultas'])
async def get_qr(session: str, request: Request):
    validate_session(session)
    return await request_session('GET', '/qr', dict(request.headers), None, session)


@app.get('/status/{session}', tags=['consultas'])
async def get_status(session: str, request: Request):
    validate_session(session)
    return await request_session('GET', '/status', dict(request.headers), None, session)


@app.get('/status-all', tags=['administración'])
async def status_all():
    async def status(session):
        response = await request_session('GET', '/status', {}, None, session)
        state = 'error'
        if response.status_code == 200:
            try:
                state = json.loads(response.body).get('state', 'unknown')
            except (ValueError, AttributeError):
                state = 'unknown'
        return {'session': session, 'state': state, 'port': SESSIONS_PORT[session]}
    return await asyncio.gather(*(status(session) for session in SESSIONS))


@app.get('/debug', tags=['administración'])
async def debug():
    with send_count_lock:
        counts, inflight = dict(session_send_count), dict(session_inflight)
    return {'session_send_counts': counts, 'session_inflight': inflight,
            'sessions': SESSIONS, 'session_to_port': SESSIONS_PORT}


@app.get('/', tags=['salud'])
async def root():
    return {'ok': True}
