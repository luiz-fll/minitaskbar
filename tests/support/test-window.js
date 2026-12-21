import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Gtk from 'gi://Gtk?version=4.0';

// Small standalone Wayland client used by the automation tests. It creates a
// normal application window, optionally with a transient dialog, and can
// change the window title when it receives SIGUSR1.

const options = {
    title: 'Test Window',
    altTitle: null,
    width: 320,
    height: 200,
    transientTitle: null,
    nestedTransientTitle: null,
    modal: false,
    count: 1,
    appId: 'org.gnome.MiniTaskbarTestClient',
};

for (let i = 0; i < ARGV.length; i++) {
    const arg = ARGV[i];
    if (arg === '--title')
        options.title = ARGV[++i];
    else if (arg === '--alt-title')
        options.altTitle = ARGV[++i];
    else if (arg === '--width')
        options.width = Number.parseInt(ARGV[++i], 10);
    else if (arg === '--height')
        options.height = Number.parseInt(ARGV[++i], 10);
    else if (arg === '--transient-title')
        options.transientTitle = ARGV[++i];
    else if (arg === '--nested-transient-title')
        options.nestedTransientTitle = ARGV[++i];
    else if (arg === '--modal')
        options.modal = true;
    else if (arg === '--count')
        options.count = Number.parseInt(ARGV[++i], 10);
    else if (arg === '--app-id')
        options.appId = ARGV[++i];
    else
        throw new Error(`Unknown argument: ${arg}`);
}

GLib.set_prgname('gnome-minitaskbar-test');
GLib.set_application_name('Mini Taskbar Test');
Gtk.init();

const application = new Gtk.Application({
    application_id: options.appId,
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});

application.connect('activate', () => {
    const windows = [];
    for (let index = 0; index < options.count; index++) {
        const title = options.count > 1
            ? `${options.title} ${index + 1}`
            : options.title;
        const window = new Gtk.ApplicationWindow({
            application,
            title,
            default_width: options.width,
            default_height: options.height,
        });
        window.present();
        windows.push(window);
    }

    const window = windows[0];

    let transientWindow = null;
    if (options.transientTitle !== null) {
        transientWindow = new Gtk.Window({
            title: options.transientTitle,
            transient_for: window,
            modal: options.modal,
            default_width: 240,
            default_height: 120,
        });
        transientWindow.present();
    }

    if (options.nestedTransientTitle !== null && transientWindow !== null) {
        const nestedWindow = new Gtk.Window({
            title: options.nestedTransientTitle,
            transient_for: transientWindow,
            modal: true,
            default_width: 200,
            default_height: 100,
        });
        nestedWindow.present();
    }

    if (options.altTitle !== null) {
        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, 10, () => {
            window.set_title(options.altTitle);
            return GLib.SOURCE_CONTINUE;
        });
    }
});

application.run([]);
