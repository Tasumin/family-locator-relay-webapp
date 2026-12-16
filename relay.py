import asyncio, os, re, secrets, json, base64, hmac
from aiohttp import web, WSMsgType
MAX=65536
peers={}
credentials=json.loads(os.environ['INSTALLATIONS'])
async def connect(r):
    ident=r.match_info['installation']; expected=credentials.get(ident)
    if not expected or not hmac.compare_digest(r.headers.get('Authorization',''), 'Bearer '+expected): raise web.HTTPUnauthorized()
    if ident in peers: raise web.HTTPConflict()
    ws=web.WebSocketResponse(heartbeat=20,max_msg_size=MAX*4); await ws.prepare(r)
    pending={}; peers[ident]=(ws,pending)
    try:
        async for msg in ws:
            if msg.type==WSMsgType.TEXT:
                try:
                    obj=json.loads(msg.data); f=pending.get(obj['id'])
                    if f and not f.done(): f.set_result(obj)
                except (ValueError,KeyError,TypeError): pass
    finally:
        peers.pop(ident,None)
        for f in pending.values():
            if not f.done(): f.cancel()
    return ws
async def forward(r):
    ident=r.match_info['installation']; hook=r.match_info['hook']
    if not re.fullmatch(r'[a-zA-Z0-9_-]{16,128}',hook): raise web.HTTPNotFound()
    if r.method not in ('GET','POST','PUT'): raise web.HTTPMethodNotAllowed(r.method,['GET','POST','PUT'])
    if ident not in peers: raise web.HTTPServiceUnavailable()
    ws,pending=peers[ident]
    if len(pending)>=32: raise web.HTTPTooManyRequests()
    body=await r.read(); rid=secrets.token_hex(16); f=asyncio.get_running_loop().create_future(); pending[rid]=f
    try:
        await ws.send_json({'id':rid,'hook':hook,'method':r.method,'body':base64.b64encode(body).decode(),'content_type':r.headers.get('Content-Type','application/octet-stream'),'query':r.query_string})
        obj=await asyncio.wait_for(f,15)
        status=int(obj['status']); data=base64.b64decode(obj['body'],validate=True)
        if not 200<=status<=599 or len(data)>MAX: raise ValueError()
        headers={'Content-Type':obj.get('content_type','application/octet-stream'),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
        return web.Response(status=status,body=data,headers=headers)
    except asyncio.CancelledError: raise web.HTTPServiceUnavailable()
    except (Exception,): raise web.HTTPBadGateway()
    finally: pending.pop(rid,None)
async def health(r): return web.json_response({'status':'ok','connected':len(peers)})
app=web.Application(client_max_size=MAX); app.router.add_get('/health',health); app.router.add_get('/v1/connect/{installation}',connect); app.router.add_route('*','/{installation}/api/webhook/{hook}',forward)
if __name__=='__main__': web.run_app(app,host='0.0.0.0',port=9000,access_log=None)
