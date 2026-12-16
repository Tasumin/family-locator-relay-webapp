import os, asyncio, subprocess, sys, json, base64
from aiohttp import web, ClientSession
async def test():
    hook='a'*48; token='b'*64
    async def mock(r): return web.json_response({'received':await r.json()})
    app=web.Application(); app.router.add_post('/api/webhook/'+hook,mock); runner=web.AppRunner(app); await runner.setup(); await web.TCPSite(runner,'127.0.0.1',19001).start()
    env=dict(os.environ,INSTALLATIONS=json.dumps({'local-test':token})); relay=subprocess.Popen([sys.executable,'relay.py'],env=env)
    client=None
    try:
        await asyncio.sleep(2)
        async with ClientSession() as s:
            u='http://127.0.0.1:9000'; path='/local-test/api/webhook/'
            async with s.post(u+path+hook,json={'test':1}) as r: assert r.status==503
            try: await s.ws_connect(u+'/v1/connect/local-test',headers={'Authorization':'Bearer wrong'})
            except Exception as e: assert e.status==401
            else: raise AssertionError('bad credential accepted')
            client=subprocess.Popen([sys.executable,'client.py'],env=dict(os.environ,TUNNEL_URL='ws://127.0.0.1:9000/v1/connect/local-test',TUNNEL_TOKEN=token,HA_URL='http://127.0.0.1:19001',ALLOWED_HOOKS=hook))
            await asyncio.sleep(2)
            async with s.post(u+path+hook,json={'test':1}) as r: assert r.status==200; assert await r.json()=={'received':{'test':1}}
            async with s.post(u+path+'c'*48,json={}) as r: assert r.status==403
            async with s.post(u+'/other/api/webhook/'+hook,json={}) as r: assert r.status==503
        print('PASS: offline, authentication, round trip, webhook allowlist, household routing')
    finally:
        if client: client.terminate(); client.wait()
        relay.terminate(); relay.wait(); await runner.cleanup()
asyncio.run(test())
