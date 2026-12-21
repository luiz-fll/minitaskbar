import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {domain} from 'gettext';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 7000;
const POLL_MS = 50;

// Exact msgids from GNOME Shell 51's own window menu (js/ui/windowMenu.js):
// "Hide" minimizes, "Restore" covers restore-from-minimized and unmaximize,
// "Maximize", and "Close". Workspace names reuse Mutter's "Workspace %d".
const SHELL_MSGIDS = {
    minimize: 'Hide',
    restore: 'Restore',
    maximize: 'Maximize',
    close: 'Close',
};

// Installed pt_BR GNOME Shell catalog values, used only to verify that a real
// translation is picked up (English is the msgid fallback).
const PT_BR = {
    minimize: 'Ocultar',
    restore: 'Restaurar',
    maximize: 'Maximizar',
    close: 'Fechar',
};

const ShellTranslations = domain('gnome-shell');
const MutterTranslations = domain('mutter');

const SUPPORT_SCRIPT = Gio.File.new_for_uri(import.meta.url)
    .get_parent()
    .get_parent()
    .get_child('support')
    .get_child('test-window.js')
    .get_path();

const clients = [];

export const METRICS = {};

function assert(condition, message) {
    if (!condition)
        throw new Error(`Localization assertion failed: ${message}`);
}

function spawnClient(...args) {
    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.NONE,
    });
    launcher.setenv('GTK_A11Y', 'none', true);
    launcher.setenv('NO_AT_BRIDGE', '1', true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);

    const proc = launcher.spawnv(['gjs', '-m', SUPPORT_SCRIPT, ...args]);
    clients.push(proc);
    return proc;
}

function stopAllClients() {
    for (const proc of [...clients]) {
        try {
            proc.force_exit();
            proc.wait(null);
        } catch (error) {
            // already exited
        }
    }
    clients.length = 0;
}

async function waitFor(predicate, description, timeoutMs = TIMEOUT_MS) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const result = predicate();
        if (result) {
            await Scripting.waitLeisure();
            return result;
        }
        await Scripting.sleep(POLL_MS);
    }
    throw new Error(`Localization assertion failed: timed out waiting for ${description}`);
}

function findWindowByTitle(title) {
    return global.display.list_all_windows()
        .find(window => window.get_title() === title) ?? null;
}

function language() {
    return (GLib.getenv('LANGUAGE') || GLib.getenv('LANG') || 'C')
        .toLowerCase();
}

function expectedLabel(kind) {
    const lang = language();
    const msgid = SHELL_MSGIDS[kind];

    if (lang.startsWith('pt'))
        return PT_BR[kind];
    if (lang.startsWith('en') || lang === 'c' || lang === 'posix')
        return msgid;
    return ShellTranslations.gettext(msgid);
}

function expectedWorkspaceName(index) {
    const lang = language();

    if (lang.startsWith('pt'))
        return `Espaço de trabalho ${index + 1}`;
    if (lang.startsWith('en') || lang === 'c' || lang === 'posix')
        return `Workspace ${index + 1}`;
    return MutterTranslations.gettext('Workspace %d')
        .replace('%d', String(index + 1));
}

async function runScenario() {
    const languageBefore = GLib.getenv('LANGUAGE');
    const langBefore = GLib.getenv('LANG');

    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();

    spawnClient('--title', 'Localization Window');
    const window = await waitFor(() => findWindowByTitle('Localization Window'),
        'localization test window');

    const taskbar = Main.panel.statusArea[ROLE]?.taskbar;
    assert(taskbar, 'taskbar is not available');
    const button = await waitFor(() =>
        taskbar.getButtonById(window.get_id()), 'localization button');

    const reopenMenu = async () => {
        button.emit('context-menu-requested');
        await Scripting.waitLeisure();
        return taskbar.contextMenu;
    };

    // Normal window: minimize, maximize, close.
    let menu = await reopenMenu();
    assert(menu.minimizeItem.label.text === expectedLabel('minimize'),
        `minimize label mismatch in locale ${language()}`);
    assert(menu.maximizeItem.label.text === expectedLabel('maximize'),
        `maximize label mismatch in locale ${language()}`);
    assert(menu.closeItem.label.text === expectedLabel('close'),
        `close label mismatch in locale ${language()}`);

    // Workspace names reuse Mutter's "Workspace %d" msgid.
    const workspaceItems = menu.workspaceItems;
    assert(workspaceItems.length ===
        global.workspace_manager.get_n_workspaces(),
    'workspace list must list every workspace');
    for (let index = 0; index < workspaceItems.length; index++) {
        assert(workspaceItems[index].label.text ===
            expectedWorkspaceName(index),
        `workspace ${index + 1} label mismatch in locale ${language()}`);
    }

    // Minimized window: restore.
    menu.minimizeItem.activate(null);
    await waitFor(() => window.minimized, 'window minimized');
    menu = await reopenMenu();
    assert(menu.minimizeItem.label.text === expectedLabel('restore'),
        `restore label mismatch in locale ${language()}`);
    menu.minimizeItem.activate(null);
    await waitFor(() => !window.minimized, 'window restored');

    // Maximized window: unmaximize also uses the Shell's restore wording.
    window.maximize();
    await waitFor(() => window.is_maximized(), 'window maximized');
    menu = await reopenMenu();
    assert(menu.maximizeItem.label.text === expectedLabel('restore'),
        `unmaximize label mismatch in locale ${language()}`);
    window.unmaximize();

    // Missing catalog entries fall back to the English msgid, never empty.
    const unknown = 'MiniTaskbar message absent from GNOME Shell';
    assert(ShellTranslations.gettext(unknown) === unknown,
        'unknown messages must fall back to the English msgid');
    assert(MutterTranslations.gettext('Workspace %d').length > 0,
        'Mutter workspace-name msgid must resolve in every locale');
    for (const item of [menu.minimizeItem, menu.maximizeItem, menu.closeItem])
        assert(item.label.text.length > 0, 'no action label may be empty');

    assert(GLib.getenv('LANGUAGE') === languageBefore &&
        GLib.getenv('LANG') === langBefore,
    'the extension must not modify the locale environment');
}

export async function run() {
    try {
        await runScenario();
    } finally {
        stopAllClients();
        await Scripting.sleep(150);
        await Scripting.waitLeisure();
    }
}

export function finish() {
    stopAllClients();
}
