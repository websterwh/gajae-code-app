"""Act as the panel on a private D-Bus display, exercising the packaged AppIndicator."""
import subprocess
import sys
import time

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

WATCHER = 'org.kde.StatusNotifierWatcher'
PROPERTIES = 'org.freedesktop.DBus.Properties'
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()


class Panel(dbus.service.Object):
    item = None

    @dbus.service.method(WATCHER, in_signature='s', sender_keyword='sender')
    def RegisterStatusNotifierItem(self, service, sender=None):
        self.item = (sender, service) if service.startswith('/') else (service, '/StatusNotifierItem')
        self.StatusNotifierItemRegistered(''.join(self.item))

    @dbus.service.signal(WATCHER, signature='s')
    def StatusNotifierItemRegistered(self, item):
        pass

    @dbus.service.method(PROPERTIES, in_signature='s', out_signature='a{sv}')
    def GetAll(self, interface):
        return dict(IsStatusNotifierHostRegistered=dbus.Boolean(True),
                    ProtocolVersion=dbus.Int32(0),
                    RegisteredStatusNotifierItems=dbus.Array(
                        [''.join(self.item)] if self.item else [], signature='s'))

    @dbus.service.method(PROPERTIES, in_signature='ss', out_signature='v')
    def Get(self, interface, key):
        return self.GetAll(interface)[key]


def wait_for(check, description):
    context = GLib.MainContext.default()
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        while context.pending():
            context.iteration(False)
        if app.poll() is not None:
            raise RuntimeError(f'Application exited early ({app.returncode})')
        result = check()
        if result:
            return result
        time.sleep(.1)
    raise TimeoutError(description)


def visible():
    return subprocess.run(['xdotool', 'search', '--onlyvisible', '--name',
                           'Gajae Desktop.*Settings'], capture_output=True).stdout.strip()


def click(label):
    _, layout = menu.GetLayout(0, -1, dbus.Array([], signature='s'))
    entries = {str(props.get('label', '')).replace('_', ''): item
               for item, props, _ in layout[2]}
    menu.Event(entries[label], 'clicked', dbus.String('', variant_level=1), dbus.UInt32(0))


name = dbus.service.BusName(WATCHER, bus, do_not_queue=True)
panel = Panel(bus, '/StatusNotifierWatcher')
app = subprocess.Popen([sys.argv[1]])
try:
    window = wait_for(visible, 'Settings window')
    item = bus.get_object(*wait_for(lambda: panel.item, 'AppIndicator registration'))
    path = dbus.Interface(item, PROPERTIES).Get('org.kde.StatusNotifierItem', 'Menu')
    menu = dbus.Interface(bus.get_object(panel.item[0], path), 'com.canonical.dbusmenu')
    subprocess.run(['xdotool', 'windowactivate', '--sync', window, 'key', 'alt+F4'], check=True)
    wait_for(lambda: not visible(), 'hide on close')
    click('Settings...')
    wait_for(visible, 'tray reopen')
    click('Quit Gajae')
    assert app.wait(timeout=15) == 0
    print('Linux AppIndicator registered, hid, reopened Settings and quit cleanly')
finally:
    if app.poll() is None:
        app.kill()
        app.wait()
