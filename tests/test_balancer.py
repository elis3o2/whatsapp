import asyncio
import importlib.util
import json
import unittest
from unittest.mock import patch

import httpx
import utils
from config import SESSIONS

spec = importlib.util.spec_from_file_location('core_server', 'core-server.py')
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)


class BalancerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        for session in SESSIONS:
            utils.session_send_count[session] = 0
            utils.session_inflight[session] = 0

    def client(self, handler):
        return patch.object(utils, '_client', lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))

    async def send(self, preferred=None):
        return await utils.forward_request('POST', '/enviar-mensaje', {}, {}, b'{}', preferred)

    async def test_connect_failure_and_not_ready_fail_over(self):
        calls = []
        async def handler(request):
            calls.append(request.url.port)
            if len(calls) == 1:
                raise httpx.ConnectError('offline', request=request)
            if len(calls) == 2:
                return httpx.Response(503, json={'code': -4})
            return httpx.Response(200, json={'session': SESSIONS[2]})
        with self.client(handler):
            response = await self.send()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(calls), 3)
        self.assertEqual(sum(utils.session_send_count.values()), 1)
        self.assertEqual(sum(utils.session_inflight.values()), 0)

    async def test_uncertain_send_is_not_repeated(self):
        for failure in ('read_timeout', 'write_error', 'server_error', 'unknown_503'):
            with self.subTest(failure=failure):
                calls = []
                async def handler(request):
                    calls.append(request.url.port)
                    if failure == 'read_timeout':
                        raise httpx.ReadTimeout('late', request=request)
                    if failure == 'write_error':
                        raise httpx.WriteError('broken', request=request)
                    return httpx.Response(503 if failure == 'unknown_503' else 500, json={'code': -5})
                with self.client(handler):
                    response = await self.send()
                self.assertEqual(len(calls), 1)
                self.assertIn(response.status_code, (500, 503, 504))
                self.assertEqual(sum(utils.session_inflight.values()), 0)
                if response.status_code == 504:
                    self.assertFalse(json.loads(response.body)['reenviar'])

    async def test_concurrent_sends_are_balanced_without_blocking(self):
        ports = []
        both_started = asyncio.Event()
        async def handler(request):
            ports.append(request.url.port)
            if len(ports) == 2:
                both_started.set()
            await asyncio.wait_for(both_started.wait(), .5)
            return httpx.Response(200, json={})
        with self.client(handler):
            await asyncio.gather(self.send(), self.send())
        self.assertEqual(len(set(ports)), 2)

    async def test_preferred_session_and_single_session_queries(self):
        urls = []
        async def handler(request):
            urls.append(str(request.url))
            return httpx.Response(200, json={})
        with self.client(handler):
            await self.send(SESSIONS[1])
            await utils.request_session('GET', '/estado', {}, {'id': 'test', 'numero': '5491100000000'}, SESSIONS[1])
        self.assertIn(':3022/', urls[0])
        self.assertIn(':3022/estado?', urls[1])

    async def test_api_routes_and_multipart_are_forwarded(self):
        captured = []
        async def backend(request):
            captured.append(request)
            return httpx.Response(200, json={'session': SESSIONS[0]})
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=core.app), base_url='http://test') as client:
            with self.client(backend):
                response = await client.post('/enviar-mensaje', json={'numero': '5491100000000', 'texto': 'Hola'})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(json.loads(captured[-1].content)['texto'], 'Hola')
                response = await client.post('/enviar-archivo?session=a', data={'numero': '5491100000000'}, files={'archivo': ('test.txt', b'payload')})
                self.assertEqual(response.status_code, 200)
                self.assertIn(b'payload', captured[-1].content)
                await client.get('/get_mensajes?session=a&numero=5491100000000')
                self.assertEqual(captured[-1].url.path, '/get_mensajes')
                await client.get('/estado/a/test-id/5491100000000')
                self.assertEqual(captured[-1].url.params['id'], 'test-id')
                self.assertEqual((await client.get('/status/no-existe')).status_code, 400)
                self.assertEqual((await client.post('/enviar-mensaje', json={'numero': '5491100000000', 'texto': 'hola', 'session': 'no-existe'})).status_code, 400)
            for url in ['/start_flow', '/esperar']:
                self.assertEqual((await client.post(url, json={})).status_code, 404)
            self.assertEqual((await client.get('/respuesta')).status_code, 404)

    async def test_status_all_runs_concurrently(self):
        calls = []
        all_started = asyncio.Event()
        async def backend(request):
            calls.append(request.url.port)
            if len(calls) == len(SESSIONS):
                all_started.set()
            await asyncio.wait_for(all_started.wait(), 1)
            return httpx.Response(200, json={'state': 'CONNECTED'})
        with self.client(backend):
            states = await core.status_all()
        self.assertEqual(len(states), len(SESSIONS))
        self.assertTrue(all(item['state'] == 'CONNECTED' for item in states))

    async def test_headers_match_decoded_body(self):
        import gzip
        async def handler(request):
            self.assertNotIn('x-internal', request.headers)
            return httpx.Response(200, headers={'content-encoding': 'gzip'}, content=gzip.compress(b'{"ok":true}'))
        with self.client(handler):
            response = await utils.forward_request('POST', '/enviar-mensaje', {'connection': 'x-internal', 'x-internal': 'secret'}, {}, b'{}')
        self.assertNotIn('content-encoding', response.headers)
        self.assertEqual(int(response.headers['content-length']), len(response.body))
        self.assertEqual(json.loads(response.body), {'ok': True})


if __name__ == '__main__':
    unittest.main()
