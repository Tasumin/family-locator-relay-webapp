import secrets,json,pathlib
p=pathlib.Path('.env')
if p.exists(): raise SystemExit('.env already exists; not overwriting')
t=secrets.token_hex(32); h=secrets.token_hex(24)
p.write_text("INSTALLATIONS='"+json.dumps({'local-test':t})+"'\nTUNNEL_TOKEN="+t+"\nHA_URL=http://192.168.1.150:8123\nALLOWED_HOOKS="+h+'\n')
print('Created .env. Edit HA_URL. Test webhook:',h)
