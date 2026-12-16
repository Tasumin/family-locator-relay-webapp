import asyncio, os, json, base64
import aiohttp
MAX=65536
async def main():
    url=os.environ['TUNNEL_URL']; token=os.environ['TUNNEL_TOKEN']; target=os.environ['HA_URL'].rstrip('/'); allowed=set(os.environ['ALLOWED_HOOKS'].split(','))
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as s:
        delay=1
        while True:
            try:
                async with s.ws_connect(url,headers={'Authorization':'Bearer '+token},heartbeat=20,max_msg_size=MAX*4) as ws:
                    print('Tunnel connected',flush=True); delay=1
                    async for msg in ws:
                        if msg.type!=aiohttp.WSMsgType.TEXT: continue
                        try:
                            req=json.loads(msg.data); hook=req['hook']; status=403; body=b''; ct='text/plain'
                            if hook in allowed and req['method'] in ('GET','HEAD','POST','PUT'):
                                try:
                                    u=target+'/api/webhook/'+hook
                                    if req.get('query'): u+='?'+req['query']
                                    async with s.request(req['method'],u,data=base64.b64decode(req['body'],validate=True),headers={'Content-Type':req['content_type'],'User-Agent':req.get('user_agent',''),'Accept-Language':req.get('accept_language','')},allow_redirects=False) as res:
                                        status=res.status; ct=res.headers.get('Content-Type','application/octet-stream'); body=await res.content.read(MAX+1)
                                        if len(body)>MAX or 300<=status<400: status=502; body=b''
                                except Exception: status=502; body=b''
                            await ws.send_json({'id':req['id'],'status':status,'body':base64.b64encode(body).decode(),'content_type':ct})
                        except (ValueError,KeyError,TypeError): continue
            except (aiohttp.ClientError, asyncio.TimeoutError,OSError): pass
            print('Disconnected; reconnecting',flush=True); await asyncio.sleep(delay); delay=min(delay*2,30)
if __name__=='__main__': asyncio.run(main())
