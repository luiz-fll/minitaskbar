# gnome-minitaskbar

A mini taskbar integrated into GNOME's top panel, inspired by the Windows 7
taskbar. Each eligible open window gets its own taskbar item; the focused window
is shown with an expandable pill containing its icon and title.

Target platform: **GNOME Shell 51** (GJS / ES Modules).

See `SPECIFICATION.md` for the functional specification and
`IMPLEMENTATION_PLAN.md` for the phased implementation roadmap.

## Status

Phases 0–3 are complete. The extension discovers and tracks eligible windows
across workspaces and maintains one authoritative ordered window array for the
future taskbar and overflow views. Ordering supports appending new windows,
removal, manual drag reordering, overflow activation to front, and persistent
displacement from leftward pill expansion. The panel placeholder remains empty;
taskbar rendering begins in Phase 4.

See `docs/WINDOW_TRACKING.md` for the window filtering policy, tracker API,
events, and limitations, and `docs/WINDOW_ORDERING.md` for the authoritative
ordering model.

## Project structure

```
.
├── docs/                  Development, environment, and tracking documentation
├── scripts/               Isolated test helpers
├── src/                   Extension source modules
├── tests/automation/      GNOME Shell automation test scripts
├── tests/support/         Isolated test client helpers
├── IMPLEMENTATION_PLAN.md
├── SPECIFICATION.md
└── README.md
```

## Requirements

Observed versions on the development host:

- GNOME Shell 51.2
- Mutter 51.2
- GJS 1.90.2
- `dbus-run-session`
- `gnome-shell-test-tool`
- `gnome-extensions`

## Development and testing

**Never test in the host's active GNOME session.** Do not restart the host
shell, enable development extensions in it, or modify its settings.

Run the headless, fully isolated environment smoke test:

```sh
./scripts/run-headless-test.sh tests/automation/smoke.js
```

The wrapper starts a headless GNOME Shell inside a private D-Bus session with a
temporary `HOME` and private `XDG_RUNTIME_DIR`, then cleans up on exit.

Pack the extension and run the Phase 1 lifecycle, Phase 2 tracking, and
Phase 3 ordering tests:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/phase1.js
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/phase2.js
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/phase3.js
```

Additional automation scripts can be loaded the same way:

```sh
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/<script>.js
```

For interactive visual inspection, run the isolated nested GNOME Shell devkit:

```sh
./scripts/run-devkit-shell.sh
```

Optionally load an extension package inside it:

```sh
./scripts/run-devkit-shell.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip
```

See `docs/ENVIRONMENT.md` for environment details and known limitations.
