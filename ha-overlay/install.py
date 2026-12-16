"""Apply optional relay lifecycle hooks to a compatible Family Locator checkout/config."""
import pathlib
import sys
import shutil
import py_compile

target = pathlib.Path(sys.argv[1])
init = target / "__init__.py"
source = init.read_text()
marker = "    fl.relay_client = await start_relay(fl)"
if marker not in source:
    replacements = [
        ("from .hub import FamilyLocator", "from .hub import FamilyLocator\nfrom .trailvyu_relay import start_relay"),
        ("    hass.async_create_task(fl.async_prune())\n    return True", "    hass.async_create_task(fl.async_prune())\n" + marker + "\n    return True"),
        ("        await fl.async_unload()", "        if getattr(fl, 'relay_client', None):\n            await fl.relay_client.stop()\n        await fl.async_unload()"),
    ]
    for old, new in replacements:
        if source.count(old) != 1:
            raise SystemExit("Unsupported upstream version; no changes applied")
        source = source.replace(old, new)
    compile(source, str(init), "exec")
    backup = init.with_suffix(".py.pre-trailvyu")
    if not backup.exists():
        shutil.copy2(init, backup)
    shutil.copy2(pathlib.Path(__file__).with_name("trailvyu_relay.py"), target / "trailvyu_relay.py")
    init.write_text(source)
else:
    shutil.copy2(pathlib.Path(__file__).with_name("trailvyu_relay.py"), target / "trailvyu_relay.py")
print("Relay overlay installed. Restart Home Assistant after configuring credentials.")
