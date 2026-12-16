"""Optional TrailVyu relay client for Family Locator (local overlay)."""
import asyncio
import base64
import json
import logging
import re
import time
from contextlib import suppress
from pathlib import Path
import aiohttp

_LOGGER = logging.getLogger(__name__)
MAX = 65536

class RelayClient:
    def __init__(self, fl, cfg):
        self.fl = fl
        self.cfg = cfg
        self.task = None
        self.connected = False

    def hooks(self):
        now = time.time()
        return {m["webhook_id"] for m in self.fl.members.values() if re.fullmatch(r"[a-f0-9]{48}", m.get("webhook_id", ""))} | {
            "fljoin_" + token for token, inv in self.fl.data["invites"].items()
            if re.fullmatch(r"[A-Za-z0-9_-]{24}", token) and inv["expires"] > now and not inv.get("used") and inv["member"] in self.fl.members
        }

    async def stop(self):
        if self.task:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task

    async def run(self):
        delay = 1
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12), cookie_jar=aiohttp.DummyCookieJar()) as session:
            while True:
                try:
                    async with session.ws_connect(self.cfg["tunnel_url"], headers={"Authorization": "Bearer " + self.cfg["tunnel_token"]}, heartbeat=20, max_msg_size=MAX*4) as ws:
                        last = None
                        delay = 1
                        while not ws.closed:
                            hooks = self.hooks()
                            if hooks != last:
                                await ws.send_json({"type": "sync_hooks", "hooks": sorted(hooks)})
                                last = hooks
                            try:
                                msg = await ws.receive(timeout=2)
                            except asyncio.TimeoutError:
                                continue
                            if msg.type != aiohttp.WSMsgType.TEXT:
                                if msg.type in (aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.ERROR):
                                    break
                                continue
                            req = json.loads(msg.data)
                            if req.get("type") == "sync_ack":
                                self.connected = bool(req.get("ok"))
                                if not self.connected:
                                    _LOGGER.warning("TrailVyu relay rejected webhook synchronization")
                                    break
                                continue
                            await self.forward(session, ws, req)
                except (aiohttp.ClientError, OSError, ValueError, KeyError, asyncio.TimeoutError):
                    _LOGGER.warning("TrailVyu relay disconnected; reconnecting")
                finally:
                    self.connected = False
                await asyncio.sleep(delay)
                delay = min(30, delay * 2)

    async def forward(self, session, ws, req):
        status, body, ct = 403, b"", "text/plain"
        hook = req.get("hook", "")
        method = req.get("method")
        if hook in self.hooks() and method in (("GET", "HEAD") if hook.startswith("fljoin_") else ("POST", "PUT")):
            try:
                payload = base64.b64decode(req["body"], validate=True)
                if len(payload) > MAX:
                    raise ValueError("payload limit")
                url = self.cfg.get("ha_url", "http://127.0.0.1:8123").rstrip("/") + "/api/webhook/" + hook
                if req.get("query"):
                    url += "?" + req["query"]
                async with session.request(method, url, data=payload, headers={"Content-Type": req["content_type"], "User-Agent": req.get("user_agent", ""), "Accept-Language": req.get("accept_language", "")}, allow_redirects=False) as response:
                    status, ct = response.status, response.headers.get("Content-Type", "application/octet-stream")
                    chunks = bytearray()
                    async for chunk in response.content.iter_chunked(8192):
                        chunks.extend(chunk)
                        if len(chunks) > MAX:
                            raise ValueError("response limit")
                    body = bytes(chunks)
                    if 300 <= status < 400:
                        status, body = 502, b""
            except (aiohttp.ClientError, OSError, ValueError, KeyError, asyncio.TimeoutError):
                status, body = 502, b""
        await ws.send_json({"id": req["id"], "status": status, "body": base64.b64encode(body).decode(), "content_type": ct})

async def start_relay(fl):
    path = Path(fl.hass.config.path("family_locator_relay.json"))
    def load():
        if not path.exists():
            return None
        return json.loads(path.read_text())
    try:
        cfg = await fl.hass.async_add_executor_job(load)
        if not cfg:
            return None
        if not re.fullmatch(r"wss://trailvyu\.com/relay/v1/connect/ha-[a-f0-9]{24}", cfg["tunnel_url"]) or not re.fullmatch(r"[a-f0-9]{64}", cfg["tunnel_token"]):
            raise ValueError("Invalid relay credentials")
        client = RelayClient(fl, cfg)
        client.task = asyncio.create_task(client.run())
        return client
    except (OSError, ValueError, KeyError, TypeError):
        _LOGGER.error("Invalid family_locator_relay.json; relay disabled")
        return None
